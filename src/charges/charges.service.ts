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
import { PaymentMethod } from '../payment-methods/entities/payment-method.entity';
import { Charge } from './entities/charge.entity';
import { Payment } from './entities/payment.entity';

/**
 * What is owed and what was paid: charges, outstanding and overdue (derived,
 * never stored), voiding a pending renewal, payments and their receipts.
 */
@Injectable()
export class ChargesService {
  constructor(
    private readonly organization: OrganizationClient,
    private readonly people: PeopleClient,
    private readonly outbox: OutboxService,
    private readonly transaction: TenantTransaction,
  ) {}

  /** Outstanding first by due date when listing PENDING; otherwise newest first. */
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
      // Overdue first, so the front desk sees them on top.
      const items = page.map(chargeView).sort((a, b) => Number(b.overdue) - Number(a.overdue));
      const last = page[page.length - 1];
      return { items, nextCursor: rows.length > limit && last ? encodeCursor(last.createdAt.toISOString(), last.id) : null };
    });
  }

  /** Only a pending renewal, with a reason; kept, announced, final. */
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
      const last = page[page.length - 1];
      return {
        items: page.map((p) => paymentView(p, names.get(p.paymentMethodId)!)),
        nextCursor: rows.length > limit && last ? encodeCursor(last.paidAt.toISOString(), last.id) : null,
      };
    });
  }

  payment(s: Session, id: string) {
    return this.transaction.run(s.tenantId, async (em) => {
      const { p, methodName } = await findPayment(em, id);
      const charges = await settledBy(em, id);
      return { ...paymentView(p, methodName), charges: charges.map(chargeView) };
    });
  }

  /**
   * The receipt: every figure from this service's own
   * records, so it is the same every time; the gym's and client's names are
   * labels read now, and left out if their owners cannot answer.
   */
  async receipt(s: Session, id: string) {
    const { p, methodName, charges } = await this.transaction.run(s.tenantId, async (em) => ({ ...(await findPayment(em, id)), charges: await settledBy(em, id) }));
    const [gymName, clientName, staffName] = await Promise.all([
      this.organization.gymName(s.tenantId),
      this.people.personName(s.tenantId, 'clients', p.clientId),
      this.people.personName(s.tenantId, 'staff', p.receivedByStaffId),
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
      reference: p.reference,
      lines: charges.map((c) => ({ description: describe(c), amount: c.amount })),
      total: p.amount,
      currency: p.currency,
    };
  }
}

async function findPayment(em: EntityManager, id: string): Promise<{ p: Payment; methodName: string }> {
  const p = await em.findOneBy(Payment, { id });
  if (!p) throw ApiError.notFound();
  return { p, methodName: (await methodNames(em, [p])).get(p.paymentMethodId)! };
}

async function methodNames(em: EntityManager, payments: Payment[]): Promise<Map<string, string>> {
  if (!payments.length) return new Map();
  const methods = await em.find(PaymentMethod, {
    select: { id: true, name: true },
    where: { id: In([...new Set(payments.map((p) => p.paymentMethodId))]) },
  });
  return new Map(methods.map((m) => [m.id, m.name]));
}

/** The enrollment fee first, then the rest in the order they were raised. */
async function settledBy(em: EntityManager, paymentId: string): Promise<Charge[]> {
  const rows = await em.find(Charge, { where: { paymentId }, order: { createdAt: 'ASC', id: 'ASC' } });
  const fee = (c: Charge) => Number(c.origin === 'ENROLLMENT_FEE');
  return rows.sort((a, b) => fee(b) - fee(a));
}
