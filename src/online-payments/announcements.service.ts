import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { OrganizationClient } from '../clients/organization.client';
import { pgCode, pgConstraint } from '../common/concurrency';
import { ApiError } from '../common/errors/api-error';
import { TenantTransaction } from '../database/tenant-transaction.service';
import { Logger, errorCode } from '../observability/logging';
import { Order } from '../orders/entities/order.entity';
import type { OrderStatus } from '../orders/interfaces/order-status.interface';
import { OrderRecords } from '../orders/order-records.service';
import { orderStatus } from '../orders/order-status';
import { CompletionService } from './completion.service';
import type { AnnouncementDto } from './dto/announcement.dto';
import type { GymConnectionDto } from './dto/gym-connection.dto';
import { OnlinePaymentGym } from './entities/online-payment-gym.entity';
import { OnlinePaymentWork } from './entities/online-payment-work.entity';
import { OnlinePayment } from './entities/online-payment.entity';
import type { Announced } from './interfaces/announced.interface';

const WORKER_TAKES_OVER_MS = 5_000;
const NOT_PAYABLE: Partial<Record<OrderStatus, string>> = {
  SOLD: 'sold', COMPLETING: 'sold', NOT_SOLD: 'closed', CLOSED: 'closed', EXPIRED: 'expired',
};

@Injectable()
export class AnnouncementsService {
  private readonly log = new Logger('announcements');

  constructor(
    private readonly transaction: TenantTransaction,
    private readonly orders: OrderRecords,
    private readonly completion: CompletionService,
    private readonly organization: OrganizationClient,
  ) {}

  async order(tenantId: string, orderId: string) {
    const { order, reason } = await this.transaction.run(tenantId, async (em) => {
      const found = await em.findOneBy(Order, { id: orderId });
      if (!found) throw ApiError.notFound();
      return { order: found, reason: await this.notPayable(em, found) };
    });
    const gymName = await this.organization.gymName(tenantId);
    const plan = order.terms.terms.name;
    return {
      orderId, tenantId, amount: order.total, currency: order.currency, description: gymName ? `${plan} en ${gymName}` : plan,
      payable: reason === null, reason,
    };
  }

  async announce(tenantId: string, orderId: string, reference: string, dto: AnnouncementDto): Promise<Announced> {
    let id: string;
    try {
      id = await this.transaction.run(tenantId, (em) => this.keep(em, tenantId, orderId, reference, dto));
    } catch (err) {
      if (pgCode(err) === '23505' && pgConstraint(err) === 'online_payments_reference') throw ofAnotherOrder();
      throw err;
    }
    const kept = await this.announced(tenantId, id);
    if (kept.state !== 'APPROVED' || kept.outcome) return kept;
    try {
      await this.completion.complete(tenantId, id);
    } catch (err) {
      this.log.warn('payment kept, to be completed', { detail: errorCode(err) });
    }
    return this.announced(tenantId, id);
  }

  connect(tenantId: string, dto: GymConnectionDto): Promise<void> {
    return this.transaction.run(tenantId, async (em) => {
      await em.upsert(OnlinePaymentGym, { tenantId, connected: dto.connected, payUrl: dto.payUrl, updatedAt: new Date() }, ['tenantId']);
    });
  }

  private async keep(em: EntityManager, tenantId: string, orderId: string, reference: string, dto: AnnouncementDto): Promise<string> {
    const lock = { mode: 'pessimistic_write' as const };
    const order = await em.findOne(Order, { where: { id: orderId }, lock });
    if (!order) throw ApiError.notFound();
    const known = await em.findOne(OnlinePayment, { where: { reference }, lock });
    if (known && known.orderId !== orderId) throw ofAnotherOrder();
    if (known && (known.state === 'APPROVED' || known.state === dto.state || dto.state === 'STARTED')) return known.id;

    const now = new Date();
    const announced = { state: dto.state, amount: dto.amount, currency: dto.currency, means: dto.means ?? known?.means ?? null };
    const moment = { STARTED: { startedAt: now }, APPROVED: { approvedAt: now }, ENDED: { endedAt: now } }[dto.state];
    const id = known?.id ?? randomUUID();
    if (known) {
      await em.update(OnlinePayment, { id }, { ...announced, ...moment });
    } else {
      if (dto.state === 'STARTED' && (await this.notPayable(em, order))) {
        throw ApiError.conflict('order-not-payable', 'The order can no longer be paid');
      }
      await em.insert(OnlinePayment, { id, tenantId, orderId, reference, ...announced, ...moment, createdAt: now });
    }
    if (dto.state === 'APPROVED') {
      await em.insert(OnlinePaymentWork, { onlinePaymentId: id, tenantId, nextAttemptAt: new Date(now.getTime() + WORKER_TAKES_OVER_MS) });
    }
    return id;
  }

  private async notPayable(em: EntityManager, order: Order): Promise<string | null> {
    const status = orderStatus(order, await this.orders.payments(em, order.id));
    return NOT_PAYABLE[status] ?? (order.total > 0 ? null : 'nothing-to-pay');
  }

  private announced(tenantId: string, id: string): Promise<Announced> {
    return this.transaction.run(tenantId, async (em) => {
      const p = await em.findOneByOrFail(OnlinePayment, { id });
      return { state: p.state, outcome: p.outcome, reason: p.unsoldReason };
    });
  }
}

function ofAnotherOrder(): ApiError {
  return ApiError.conflict('reference-of-another-order', 'This reference was announced for another order');
}
