import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { type EntityManager, In, Not } from 'typeorm';
import { CatalogClient } from '../clients/catalog.client';
import type { PurchasableTerms } from '../clients/interfaces/purchasable-terms.interface';
import { OrganizationClient } from '../clients/organization.client';
import { PeopleClient } from '../clients/people.client';
import { pgCode, pgConstraint } from '../common/concurrency';
import { ApiError } from '../common/errors/api-error';
import type { ClientSession } from '../common/interfaces/client-session.interface';
import { TenantTransaction } from '../database/tenant-transaction.service';
import { OnlinePaymentGym } from '../online-payments/entities/online-payment-gym.entity';
import { membershipEnd } from '../pricing/duration';
import { toCents } from '../pricing/pricing';
import { figures } from '../sales/figures';
import type { Facts } from '../sales/interfaces/sale-facts.interface';
import { settledInOrder } from '../sales/settled-in-order';
import type { OrderChoiceDto } from './dto/order-choice.dto';
import type { PlaceOrderDto } from './dto/place-order.dto';
import { Order } from './entities/order.entity';
import type { OrderView } from './interfaces/order-view.interface';
import { OrderRecords } from './order-records.service';
import { orderStatus } from './order-status';
import { orderView } from './orders.mapper';

const DAY_MS = 24 * 60 * 60 * 1000;
const RECENT_ORDERS = 10;
const PLACING_ATTEMPTS = 30;
const NO_LONGER_SOLD = new Set(['plan-archived', 'not-offered-here', 'plan-not-shown']);

@Injectable()
export class OrdersService {
  constructor(
    private readonly people: PeopleClient,
    private readonly organization: OrganizationClient,
    private readonly catalog: CatalogClient,
    private readonly transaction: TenantTransaction,
    private readonly records: OrderRecords,
  ) {}

  async figures(c: ClientSession, choice: OrderChoiceDto) {
    const { kind, facts } = await this.facts(c, choice);
    return described(kind, facts);
  }

  async place(c: ClientSession, dto: PlaceOrderDto): Promise<OrderView> {
    const { kind, facts } = await this.facts(c, dto);
    const { terms, config } = facts;
    const fig = figures(kind, facts);
    if (toCents(dto.total) !== toCents(fig.total)) {
      throw new ApiError(422, 'amount-mismatch', 'The figures changed; look at them again', undefined, [], { figures: described(kind, facts) });
    }
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.transaction.run(c.tenantId, async (em) => {
          const open = await this.records.lockOpen(em, c.clientId);
          await this.kindFor(em, c.clientId);
          if (open) {
            const payments = await this.records.payments(em, open.id);
            const status = refuseWhilePaying(orderStatus(open, payments));
            const same = open.planId === dto.planId && open.branchId === dto.branchId && toCents(open.total) === toCents(fig.total);
            if (status === 'OPEN' && same) return this.view(em, open);
            await this.records.close(em, open.id, 'REPLACED');
          }
          const id = randomUUID();
          const createdAt = new Date();
          await em.insert(Order, {
            id, tenantId: c.tenantId, clientId: c.clientId, kind, branchId: dto.branchId, planId: dto.planId,
            terms: { terms, basePrice: fig.basePrice, discountAmount: fig.discountAmount, finalPrice: fig.finalPrice },
            enrollmentFee: fig.enrollmentFee, total: fig.total, currency: fig.currency, timezone: config.timezone,
            createdAt, holdsUntil: new Date(createdAt.getTime() + DAY_MS),
          });
          return this.view(em, await em.findOneByOrFail(Order, { id }));
        });
      } catch (err) {
        if (pgCode(err) !== '23505' || pgConstraint(err) !== 'orders_one_open' || attempt === PLACING_ATTEMPTS) throw err;
      }
    }
  }

  async current(c: ClientSession): Promise<OrderView | null> {
    const found = await this.transaction.run(c.tenantId, (em) => this.lastOf(em, c.clientId));
    if (found?.status !== 'OPEN' || (await this.stillSold(c.tenantId, found))) return found;
    return this.transaction.run(c.tenantId, async (em) => {
      const open = await this.records.lockOpen(em, c.clientId);
      if (open?.id === found.orderId && orderStatus(open, await this.records.payments(em, open.id)) === 'OPEN') {
        await this.records.close(em, open.id, 'NOT_SOLD_NOW');
      }
      return this.lastOf(em, c.clientId);
    });
  }

  drop(c: ClientSession): Promise<void> {
    return this.transaction.run(c.tenantId, async (em) => {
      const open = await this.records.lockOpen(em, c.clientId);
      if (!open) return;
      refuseWhilePaying(orderStatus(open, await this.records.payments(em, open.id)));
      await this.records.close(em, open.id, 'DROPPED');
    });
  }

  openOf(tenantId: string, clientIds: string[]) {
    return this.transaction.run(tenantId, async (em) => {
      const orders = await em.find(Order, { where: { clientId: In(clientIds), state: 'OPEN' }, order: { createdAt: 'DESC', id: 'ASC' } });
      const items = [];
      for (const o of orders) {
        const status = orderStatus(o, await this.records.payments(em, o.id));
        if (status === 'EXPIRED') continue;
        items.push({
          orderId: o.id, clientId: o.clientId, planId: o.planId, planName: o.terms.terms.name, branchId: o.branchId,
          total: o.total, currency: o.currency, holdsUntil: o.holdsUntil.toISOString(), status,
        });
      }
      return { items };
    });
  }

  private async facts(c: ClientSession, choice: OrderChoiceDto): Promise<{ kind: Order['kind']; facts: Facts }> {
    const kind = await this.transaction.run(c.tenantId, (em) => this.kindFor(em, c.clientId));
    const [, , config, terms] = await settledInOrder([
      this.people.activeClient(c.tenantId, c.clientId),
      this.organization.activeBranchOf(c.tenantId, choice.branchId),
      this.organization.configurationOf(c.tenantId),
      this.shownTerms(c.tenantId, choice),
    ] as const);
    return { kind, facts: { terms, config } };
  }

  private async kindFor(em: EntityManager, clientId: string): Promise<Order['kind']> {
    const { enrollment, active, pending } = await this.records.standing(em, clientId);
    if (active) {
      throw ApiError.conflict('membership-still-active', 'The client already holds an active membership', { endsAt: active.endsAt.toISOString() });
    }
    if (pending) {
      throw ApiError.conflict('renewal-pending', 'The client already has a renewal waiting to be paid at the gym', {
        amount: pending.amount, currency: pending.currency, dueAt: pending.dueAt?.toISOString() ?? null,
      });
    }
    return enrollment ? 'RENEWAL' : 'ENROLLMENT';
  }

  private async shownTerms(tenantId: string, { planId, branchId }: OrderChoiceDto): Promise<PurchasableTerms> {
    const notShown = () => ApiError.unprocessable('plan-not-shown', 'The gym does not sell this plan online');
    try {
      const terms = await this.catalog.terms(tenantId, planId, branchId, undefined, new Date());
      if (terms.shownOnPage === false) throw notShown();
      return terms;
    } catch (err) {
      throw err instanceof ApiError && err.slug === 'plan-not-found' ? notShown() : err;
    }
  }

  private async stillSold(tenantId: string, order: OrderView): Promise<boolean> {
    try {
      await this.shownTerms(tenantId, order);
      return true;
    } catch (err) {
      return !(err instanceof ApiError && NO_LONGER_SOLD.has(err.slug));
    }
  }

  private async lastOf(em: EntityManager, clientId: string): Promise<OrderView | null> {
    const since = Date.now() - DAY_MS;
    const open = await em.findOneBy(Order, { clientId, state: 'OPEN' });
    if (open) {
      const view = await this.view(em, open);
      if (view.status !== 'EXPIRED') return view;
    }
    const ended = await em.find(Order, { where: { clientId, state: Not('OPEN') }, order: { createdAt: 'DESC', id: 'ASC' }, take: RECENT_ORDERS });
    for (const o of ended) {
      const payments = await this.records.payments(em, o.id);
      const status = orderStatus(o, payments);
      if (status === 'CLOSED' && (o.closeReason === 'DROPPED' || o.closeReason === 'REPLACED')) continue;
      const at = Math.max(o.settledAt!.getTime(), ...payments.map((p) => (status === 'NOT_SOLD' ? (p.approvedAt?.getTime() ?? 0) : 0)));
      if (at > since) return this.view(em, o);
    }
    return null;
  }

  private async view(em: EntityManager, order: Order): Promise<OrderView> {
    return orderView(order, await this.records.payments(em, order.id), await em.findOneBy(OnlinePaymentGym, { tenantId: order.tenantId }));
  }
}

function refuseWhilePaying(status: OrderView['status']): OrderView['status'] {
  if (status === 'PAYING' || status === 'COMPLETING') {
    throw ApiError.conflict('order-being-paid', 'The order is being paid and cannot be changed now');
  }
  return status;
}

function described(kind: Order['kind'], facts: Facts) {
  const { terms, config } = facts;
  const { basePrice, enrollmentFee, total, currency } = figures(kind, facts);
  const now = new Date();
  return {
    kind, planName: terms.name, durationValue: terms.durationValue, durationUnit: terms.durationUnit,
    startsAt: now.toISOString(), endsAt: membershipEnd(now, terms.durationValue, terms.durationUnit, config.timezone).toISOString(),
    basePrice, enrollmentFee, total, currency,
  };
}
