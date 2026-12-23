import { Injectable } from '@nestjs/common';
import { In, type EntityManager } from 'typeorm';
import { OrganizationClient } from '../clients/organization.client';
import { PeopleClient } from '../clients/people.client';
import { decodeCursor, encodeCursor } from '../common/concurrency';
import { ApiError } from '../common/errors/api-error';
import type { Session } from '../common/interfaces/session.interface';
import { TenantTransaction } from '../database/tenant-transaction.service';
import { OutboxService } from '../messaging/outbox.service';
import { chargeView, describe, paymentView } from './charges.mapper';
import type { ChargesQueryDto } from './dto/charges-query.dto';
import type { PaymentsQueryDto } from './dto/payments-query.dto';
import type { VoidChargeDto } from './dto/void-charge.dto';
import { OnlinePayment } from '../online-payments/entities/online-payment.entity';
import { PaymentMethod } from '../payment-methods/entities/payment-method.entity';
import { Charge } from './entities/charge.entity';
import { Payment } from './entities/payment.entity';

@Injectable()
export class ChargesService {
  constructor(
    private readonly organization: OrganizationClient,
    private readonly people: PeopleClient,
    private readonly outbox: OutboxService,
    private readonly transaction: TenantTransaction,
  ) {}

  charges(s: Pick<Session, 'tenantId'>, q: ChargesQueryDto) {
    const limit = q.limit ?? 50;
    const after = decodeCursor(q.cursor);
    const status = q.overdueOnly ? 'PENDING' : (q.status ?? null);
    return this.transaction.run(s.tenantId, async (em) => {
      const query = em.createQueryBuilder(Charge, 'c');
      if (status) query.andWhere('c.status = :status', { status });
      if (q.clientId) query.andWhere('c.clientId = :clientId', { clientId: q.clientId });
      if (q.overdueOnly) query.andWhere('c.dueAt IS NOT NULL AND c.dueAt < now()');
      if (after) query.andWhere('(c.createdAt, c.id) < (:afterAt, CAST(:afterId AS uuid))', { afterAt: new Date(after[0]), afterId: after[1] });
      const rows = await query.orderBy('c.createdAt', 'DESC').addOrderBy('c.id', 'DESC').limit(limit + 1).getMany();
      const page = rows.slice(0, limit);
      const items = page.map(chargeView).sort((a, b) => Number(b.overdue) - Number(a.overdue));
      const last = page[page.length - 1];
      return { items, nextCursor: rows.length > limit && last ? encodeCursor(last.createdAt.toISOString(), last.id) : null };
    });
  }

  void(s: Session, id: string, dto: VoidChargeDto) {
    return this.transaction.run(s.tenantId, async (em) => {
      const charge = await em.findOne(Charge, { where: { id }, lock: { mode: 'pessimistic_write' } });
      if (!charge) throw ApiError.notFound();
      if (charge.status !== 'PENDING' || charge.origin !== 'RENEWAL') {
        throw ApiError.conflict('charge-not-pending', 'Only a pending renewal can be voided');
      }
      await em.update(Charge, { id }, {
        status: 'VOIDED', voidedAt: () => 'now()', voidedByStaffId: s.staffId, voidReason: dto.reason, updatedAt: () => 'now()',
      });
      await this.outbox.announce(em, {
        tenantId: s.tenantId,
        eventType: 'billing.charge.voided',
        actorStaffId: s.staffId,
        payload: { chargeId: id, clientId: charge.clientId, reason: dto.reason },
      });
      return chargeView(await em.findOneByOrFail(Charge, { id }));
    });
  }

  payments(s: Pick<Session, 'tenantId'>, q: PaymentsQueryDto) {
    const limit = q.limit ?? 50;
    const after = decodeCursor(q.cursor);
    return this.transaction.run(s.tenantId, async (em) => {
      const query = em.createQueryBuilder(Payment, 'p');
      if (q.from) query.andWhere('p.paidAt >= :from', { from: new Date(q.from) });
      if (q.to) query.andWhere('p.paidAt < :to', { to: new Date(q.to) });
      if (q.clientId) query.andWhere('p.clientId = :clientId', { clientId: q.clientId });
      if (q.paymentMethodId) query.andWhere('p.paymentMethodId = :methodId', { methodId: q.paymentMethodId });
      if (q.staffId) query.andWhere('p.receivedByStaffId = :staffId', { staffId: q.staffId });
      if (after) query.andWhere('(p.paidAt, p.id) < (:afterAt, CAST(:afterId AS uuid))', { afterAt: new Date(after[0]), afterId: after[1] });
      const rows = await query.orderBy('p.paidAt', 'DESC').addOrderBy('p.id', 'DESC').limit(limit + 1).getMany();
      const page = rows.slice(0, limit);
      const names = await methodNames(em, page);
      const means = await meansOf(em, page);
      const last = page[page.length - 1];
      return {
        items: page.map((p) => paymentView(p, names.get(p.paymentMethodId)!, means.get(p.id) ?? null)),
        nextCursor: rows.length > limit && last ? encodeCursor(last.paidAt.toISOString(), last.id) : null,
      };
    });
  }

  payment(s: Session, id: string) {
    return this.transaction.run(s.tenantId, async (em) => {
      const { p, methodName, means } = await findPayment(em, id);
      const charges = await settledBy(em, id);
      return { ...paymentView(p, methodName, means), charges: charges.map(chargeView) };
    });
  }

  async receipt(s: Session, id: string) {
    const { p, methodName, means, charges } = await this.transaction.run(s.tenantId, async (em) => ({ ...(await findPayment(em, id)), charges: await settledBy(em, id) }));
    const [gymName, clientName, staffName] = await Promise.all([
      this.organization.gymName(s.tenantId),
      this.people.personName(s.tenantId, 'clients', p.clientId),
      p.receivedByStaffId ? this.people.personName(s.tenantId, 'staff', p.receivedByStaffId) : null,
    ]);
    return {
      receiptNumber: p.receiptNumber,
      gymName,
      clientId: p.clientId,
      clientName,
      paidAt: p.paidAt.toISOString(),
      method: methodName,
      receivedByStaffId: p.receivedByStaffId,
      staffName,
      online: p.onlinePaymentId !== null,
      means,
      reference: p.reference,
      lines: charges.map((c) => ({ description: describe(c), amount: c.amount })),
      total: p.amount,
      currency: p.currency,
    };
  }
}

async function findPayment(em: EntityManager, id: string): Promise<{ p: Payment; methodName: string; means: string | null }> {
  const p = await em.findOneBy(Payment, { id });
  if (!p) throw ApiError.notFound();
  return { p, methodName: (await methodNames(em, [p])).get(p.paymentMethodId)!, means: (await meansOf(em, [p])).get(id) ?? null };
}

async function meansOf(em: EntityManager, payments: Payment[]): Promise<Map<string, string | null>> {
  const online = payments.filter((p) => p.onlinePaymentId);
  if (!online.length) return new Map();
  const rows = await em.find(OnlinePayment, { select: { id: true, means: true }, where: { id: In(online.map((p) => p.onlinePaymentId)) } });
  return new Map(online.map((p) => [p.id, rows.find((r) => r.id === p.onlinePaymentId)?.means ?? null]));
}

async function methodNames(em: EntityManager, payments: Payment[]): Promise<Map<string, string>> {
  if (!payments.length) return new Map();
  const methods = await em.find(PaymentMethod, {
    select: { id: true, name: true },
    where: { id: In([...new Set(payments.map((p) => p.paymentMethodId))]) },
  });
  return new Map(methods.map((m) => [m.id, m.name]));
}

async function settledBy(em: EntityManager, paymentId: string): Promise<Charge[]> {
  const rows = await em.find(Charge, { where: { paymentId }, order: { createdAt: 'ASC', id: 'ASC' } });
  const fee = (c: Charge) => Number(c.origin === 'ENROLLMENT_FEE');
  return rows.sort((a, b) => fee(b) - fee(a));
}
