import { Injectable } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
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
import type { ChargeRow } from './interfaces/charge-row.interface';
import type { PaymentRow } from './interfaces/payment-row.interface';

const CHARGE_COLUMNS = `c.*, (c.status = 'PENDING' AND c.due_at IS NOT NULL AND c.due_at < now()) AS overdue`;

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
  charges(s: Session, q: ChargesQueryDto) {
    const limit = q.limit ?? 50;
    const after = decodeCursor(q.cursor);
    const status = q.overdueOnly ? 'PENDING' : (q.status ?? null);
    return this.transaction.run(s.tenantId, async (em) => {
      const rows = await em.query<ChargeRow[]>(
        `SELECT ${CHARGE_COLUMNS} FROM charges c
          WHERE ($1::text IS NULL OR c.status = $1)
            AND ($2::uuid IS NULL OR c.client_id = $2)
            AND (NOT $3::boolean OR (c.due_at IS NOT NULL AND c.due_at < now()))
            AND ($4::timestamptz IS NULL OR (c.created_at, c.id) < ($4, $5::uuid))
          ORDER BY c.created_at DESC, c.id DESC LIMIT $6`,
        [status, q.clientId ?? null, q.overdueOnly ?? false, after ? new Date(after[0]) : null, after?.[1] ?? null, limit + 1],
      );
      const page = rows.slice(0, limit);
      // Overdue first, so the front desk sees them on top.
      const items = page.map(chargeView).sort((a, b) => Number(b.overdue) - Number(a.overdue));
      const last = page[page.length - 1];
      return { items, nextCursor: rows.length > limit && last ? encodeCursor(last.created_at.toISOString(), last.id) : null };
    });
  }

  /** Only a pending renewal, with a reason; kept, announced, final. */
  void(s: Session, id: string, dto: VoidChargeDto) {
    return this.transaction.run(s.tenantId, async (em) => {
      const rows = await em.query<ChargeRow[]>(`SELECT ${CHARGE_COLUMNS} FROM charges c WHERE c.id = $1 FOR UPDATE`, [id]);
      const charge = rows[0];
      if (!charge) throw ApiError.notFound();
      if (charge.status !== 'PENDING' || charge.origin !== 'RENEWAL') {
        throw ApiError.conflict('charge-not-pending', 'Only a pending renewal can be voided');
      }
      await em.query(
        `UPDATE charges SET status = 'VOIDED', voided_at = now(), voided_by_staff_id = $2, void_reason = $3, updated_at = now() WHERE id = $1`,
        [id, s.staffId, dto.reason],
      );
      await this.outbox.announce(em, {
        tenantId: s.tenantId,
        eventType: 'billing.charge.voided',
        actorStaffId: s.staffId,
        payload: { chargeId: id, clientId: charge.client_id, reason: dto.reason },
      });
      const after = await em.query<ChargeRow[]>(`SELECT ${CHARGE_COLUMNS} FROM charges c WHERE c.id = $1`, [id]);
      return chargeView(after[0]);
    });
  }

  payments(s: Session, q: PaymentsQueryDto) {
    const limit = q.limit ?? 50;
    const after = decodeCursor(q.cursor);
    return this.transaction.run(s.tenantId, async (em) => {
      const rows = await em.query<PaymentRow[]>(
        `SELECT p.*, m.name AS method_name FROM payments p JOIN payment_methods m ON m.id = p.payment_method_id
          WHERE ($1::timestamptz IS NULL OR p.paid_at >= $1) AND ($2::timestamptz IS NULL OR p.paid_at < $2)
            AND ($3::uuid IS NULL OR p.client_id = $3) AND ($4::uuid IS NULL OR p.payment_method_id = $4)
            AND ($5::uuid IS NULL OR p.received_by_staff_id = $5)
            AND ($6::timestamptz IS NULL OR (p.paid_at, p.id) < ($6, $7::uuid))
          ORDER BY p.paid_at DESC, p.id DESC LIMIT $8`,
        [q.from ? new Date(q.from) : null, q.to ? new Date(q.to) : null, q.clientId ?? null, q.paymentMethodId ?? null,
          q.staffId ?? null, after ? new Date(after[0]) : null, after?.[1] ?? null, limit + 1],
      );
      const page = rows.slice(0, limit);
      const last = page[page.length - 1];
      return { items: page.map(paymentView), nextCursor: rows.length > limit && last ? encodeCursor(last.paid_at.toISOString(), last.id) : null };
    });
  }

  payment(s: Session, id: string) {
    return this.transaction.run(s.tenantId, async (em) => {
      const p = await findPayment(em, id);
      const charges = await settledBy(em, id);
      return { ...paymentView(p), charges: charges.map(chargeView) };
    });
  }

  /**
   * The receipt: every figure from this service's own
   * records, so it is the same every time; the gym's and client's names are
   * labels read now, and left out if their owners cannot answer.
   */
  async receipt(s: Session, id: string) {
    const { p, charges } = await this.transaction.run(s.tenantId, async (em) => ({ p: await findPayment(em, id), charges: await settledBy(em, id) }));
    const [gymName, clientName, staffName] = await Promise.all([
      this.organization.gymName(s.tenantId),
      this.people.personName(s.tenantId, 'clients', p.client_id),
      this.people.personName(s.tenantId, 'staff', p.received_by_staff_id),
    ]);
    return {
      receiptNumber: p.receipt_number,
      gymName,
      clientId: p.client_id,
      clientName,
      paidAt: p.paid_at.toISOString(),
      method: p.method_name,
      receivedByStaffId: p.received_by_staff_id,
      staffName,
      reference: p.reference,
      lines: charges.map((c) => ({ description: describe(c), amount: Number(c.amount) })),
      total: Number(p.amount),
      currency: p.currency,
    };
  }
}

async function findPayment(em: EntityManager, id: string): Promise<PaymentRow> {
  const rows = await em.query<PaymentRow[]>(
    'SELECT p.*, m.name AS method_name FROM payments p JOIN payment_methods m ON m.id = p.payment_method_id WHERE p.id = $1', [id]);
  if (!rows[0]) throw ApiError.notFound();
  return rows[0];
}

async function settledBy(em: EntityManager, paymentId: string): Promise<ChargeRow[]> {
  const rows = await em.query<ChargeRow[]>(
    `SELECT ${CHARGE_COLUMNS} FROM charges c WHERE c.payment_id = $1 ORDER BY (c.origin = 'ENROLLMENT_FEE') DESC, c.created_at, c.id`,
    [paymentId],
  );
  return rows;
}
