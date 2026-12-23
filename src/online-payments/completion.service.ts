import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { PeopleClient } from '../clients/people.client';
import { pgCode } from '../common/concurrency';
import { ApiError } from '../common/errors/api-error';
import { TenantTransaction } from '../database/tenant-transaction.service';
import { OutboxService } from '../messaging/outbox.service';
import { Metrics } from '../observability/metrics';
import { Order } from '../orders/entities/order.entity';
import { OrderRecords } from '../orders/order-records.service';
import { membershipEnd } from '../pricing/duration';
import { toCents } from '../pricing/pricing';
import { soldFrom } from '../sales/figures';
import type { PaidSale } from '../sales/interfaces/paid-sale.interface';
import { SaleRecords } from '../sales/sale-records.service';
import { OnlinePaymentWork } from './entities/online-payment-work.entity';
import { OnlinePayment } from './entities/online-payment.entity';
import type { UnsoldReason } from './interfaces/unsold-reason.interface';

const CONFLICT_ATTEMPTS = 3;

@Injectable()
export class CompletionService {
  constructor(
    private readonly people: PeopleClient,
    private readonly transaction: TenantTransaction,
    private readonly orders: OrderRecords,
    private readonly sales: SaleRecords,
    private readonly outbox: OutboxService,
    private readonly metrics: Metrics,
  ) {}

  async complete(tenantId: string, onlinePaymentId: string): Promise<void> {
    const { clientId, orderId } = await this.transaction.run(tenantId, async (em) => {
      const payment = await em.findOneByOrFail(OnlinePayment, { id: onlinePaymentId });
      return { orderId: payment.orderId, clientId: (await em.findOneByOrFail(Order, { id: payment.orderId })).clientId };
    });
    const clientActive = await this.isActive(tenantId, clientId);
    for (let attempt = 1; ; attempt++) {
      try {
        const done = await this.transaction.run(tenantId, (em) => this.settle(em, { tenantId, onlinePaymentId, orderId, clientId, clientActive }));
        if (done) this.metrics.onlinePaymentSettled(done.outcome, done.seconds);
        return;
      } catch (err) {
        if (pgCode(err) !== '23505' || attempt === CONFLICT_ATTEMPTS) throw err;
      }
    }
  }

  private async isActive(tenantId: string, clientId: string): Promise<boolean> {
    try {
      await this.people.activeClient(tenantId, clientId);
      return true;
    } catch (err) {
      if (err instanceof ApiError && err.slug === 'client-not-active') return false;
      throw err;
    }
  }

  private async settle(
    em: EntityManager,
    c: { tenantId: string; onlinePaymentId: string; orderId: string; clientId: string; clientActive: boolean },
  ): Promise<{ outcome: string; seconds: number } | undefined> {
    const lock = { mode: 'pessimistic_write' as const };
    const open = await this.orders.lockOpen(em, c.clientId);
    const order = await em.findOneOrFail(Order, { where: { id: c.orderId }, lock });
    const payment = await em.findOneOrFail(OnlinePayment, { where: { id: c.onlinePaymentId }, lock });
    if (payment.state !== 'APPROVED' || payment.outcome) return undefined;

    const now = new Date();
    const reason = await this.obstacle(em, order, payment, c.clientActive);
    if (reason) {
      if (order.state === 'OPEN') await this.orders.close(em, order.id, reason === 'sold-at-desk' ? 'SOLD_AT_DESK' : 'NOT_SOLD_NOW');
      await em.update(OnlinePayment, { id: payment.id }, { outcome: 'UNSOLD', unsoldReason: reason });
      await this.outbox.announce(em, {
        tenantId: c.tenantId, eventType: 'billing.onlinePayment.unsold', actorStaffId: null,
        payload: { onlinePaymentId: payment.id, clientId: order.clientId, amount: payment.amount, reason },
      });
    } else {
      if (open && open.id !== order.id) await this.orders.close(em, open.id, 'REPLACED');
      const sold = await this.sell(em, order, payment, now);
      await em.update(OnlinePayment, { id: payment.id }, { outcome: 'SOLD' });
      await em.update(Order, { id: order.id }, { state: 'SOLD', closeReason: null, ...sold, settledAt: now });
    }
    await em.update(OnlinePaymentWork, { onlinePaymentId: payment.id }, { doneAt: now });
    return { outcome: reason ?? 'sold', seconds: (now.getTime() - payment.approvedAt!.getTime()) / 1000 };
  }

  private async sell(em: EntityManager, order: Order, payment: OnlinePayment, now: Date): Promise<{ membershipId: string; paymentId: string }> {
    const sold = soldFrom(order);
    const sale: PaidSale = {
      tenantId: order.tenantId, maker: { orderId: order.id, onlinePaymentId: payment.id }, clientId: order.clientId, branchId: order.branchId,
      sold, startsAt: now, endsAt: membershipEnd(now, sold.terms.durationValue, sold.terms.durationUnit, order.timezone),
      methodId: await this.sales.onlineMethod(em, order.tenantId), paidAt: now, reference: payment.reference,
    };
    const { membershipId, paymentId } =
      order.kind === 'ENROLLMENT'
        ? await this.sales.enroll(em, sale, randomUUID(), toCents(order.enrollmentFee))
        : await this.sales.renew(em, sale, randomUUID());
    return { membershipId, paymentId };
  }

  private async obstacle(em: EntityManager, order: Order, payment: OnlinePayment, clientActive: boolean): Promise<UnsoldReason | undefined> {
    if (order.state === 'SOLD') return 'already-sold';
    if (toCents(payment.amount) !== toCents(order.total) || payment.currency !== order.currency) return 'amount-mismatch';
    if (!clientActive) return 'client-inactive';
    await this.sales.expireOverdue(em, order.tenantId, order.clientId);
    const { enrollment, active, pending } = await this.orders.standing(em, order.clientId);
    if (pending) return 'renewal-pending';
    const holder = active ?? (order.kind === 'ENROLLMENT' ? enrollment : null);
    if (holder) return holder.orderId ? 'already-sold' : 'sold-at-desk';
    if (order.closeReason === 'SOLD_AT_DESK') return 'sold-at-desk';
    const began = payment.startedAt ?? payment.createdAt;
    if (began >= order.holdsUntil || (order.settledAt && began >= order.settledAt)) return 'order-closed';
    return undefined;
  }
}
