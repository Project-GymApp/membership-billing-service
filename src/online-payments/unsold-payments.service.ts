import { Injectable } from '@nestjs/common';
import { In } from 'typeorm';
import { decodeCursor, encodeCursor } from '../common/concurrency';
import { ApiError } from '../common/errors/api-error';
import type { Session } from '../common/interfaces/session.interface';
import { TenantTransaction } from '../database/tenant-transaction.service';
import { OutboxService } from '../messaging/outbox.service';
import { Order } from '../orders/entities/order.entity';
import type { UnsoldQueryDto } from './dto/unsold-query.dto';
import { OnlinePayment } from './entities/online-payment.entity';

@Injectable()
export class UnsoldPaymentsService {
  constructor(
    private readonly transaction: TenantTransaction,
    private readonly outbox: OutboxService,
  ) {}

  list(s: Session, q: UnsoldQueryDto) {
    const limit = q.limit ?? 50;
    const after = decodeCursor(q.cursor);
    return this.transaction.run(s.tenantId, async (em) => {
      const query = em.createQueryBuilder(OnlinePayment, 'p').where("p.outcome = 'UNSOLD'");
      if (q.resolved !== undefined) query.andWhere(q.resolved ? 'p.resolvedAt IS NOT NULL' : 'p.resolvedAt IS NULL');
      const total = await query.getCount();
      if (after) query.andWhere('(p.approvedAt, p.id) < (:afterAt, CAST(:afterId AS uuid))', { afterAt: new Date(after[0]), afterId: after[1] });
      const rows = await query.orderBy('p.approvedAt', 'DESC').addOrderBy('p.id', 'DESC').limit(limit + 1).getMany();
      const page = rows.slice(0, limit);
      const orders = await em.findBy(Order, { id: In(page.map((p) => p.orderId)) });
      const last = page.at(-1);
      return {
        total,
        items: page.map((p) => {
          const order = orders.find((o) => o.id === p.orderId)!;
          return {
            onlinePaymentId: p.id, clientId: order.clientId, planName: order.terms.terms.name, amount: p.amount, currency: p.currency,
            means: p.means, reference: p.reference, approvedAt: p.approvedAt!.toISOString(), reason: p.unsoldReason,
            resolvedAt: p.resolvedAt?.toISOString() ?? null, resolvedByStaffId: p.resolvedByStaffId, resolution: p.resolution,
          };
        }),
        nextCursor: rows.length > limit && last ? encodeCursor(last.approvedAt!.toISOString(), last.id) : null,
      };
    });
  }

  resolve(s: Session, id: string, resolution: string): Promise<void> {
    return this.transaction.run(s.tenantId, async (em) => {
      const payment = await em.findOne(OnlinePayment, { where: { id, outcome: 'UNSOLD' }, lock: { mode: 'pessimistic_write' } });
      if (!payment) throw ApiError.notFound();
      if (payment.resolvedAt) throw ApiError.conflict('already-resolved', 'This payment was already marked as resolved');
      await em.update(OnlinePayment, { id }, { resolvedAt: new Date(), resolvedByStaffId: s.staffId, resolution });
      const { clientId } = await em.findOneByOrFail(Order, { id: payment.orderId });
      await this.outbox.announce(em, {
        tenantId: s.tenantId, eventType: 'billing.onlinePayment.resolved', actorStaffId: s.staffId, payload: { onlinePaymentId: id, clientId },
      });
    });
  }
}
