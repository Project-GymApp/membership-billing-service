import { Body, Controller, Get, HttpCode, Injectable, Module, Param, ParseUUIDPipe, Post, Query, Req } from '@nestjs/common';
import { Transform, Type } from 'class-transformer';
import { IsBoolean, IsDateString, IsIn, IsInt, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, MinLength } from 'class-validator';
import { Dependencies } from '../clients/dependencies';
import { decodeCursor, encodeCursor } from '../common/concurrency';
import { ApiError } from '../common/errors/api-error';
import { type Tx, withTenant } from '../database/db';
import { announce } from '../messaging/outbox';
import { RequiresPermission } from '../common/decorators/requires-permission.decorator';
import type { AuthenticatedRequest, Session } from '../common/interfaces/session.interface';

/**
 * What is owed and what was paid (US4, FR-021, FR-023-FR-028): charges,
 * outstanding and overdue (derived, never stored - FR-024), voiding a pending
 * renewal (Clarification Q2), payments and their receipts.
 */
const Trim = () => Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value));
const Bool = () => Transform(({ value }: { value: unknown }) => (value === 'true' ? true : value === 'false' ? false : value));
const Page = (): PropertyDecorator => (t, k) => [IsOptional(), Type(() => Number), IsInt(), Min(1), Max(200)].forEach((d) => d(t, k));
const Cursor = (): PropertyDecorator => (t, k) => [IsOptional(), IsString(), Matches(/^[A-Za-z0-9_-]{1,300}$/)].forEach((d) => d(t, k));

export class ChargesQueryDto {
  @IsOptional() @IsIn(['PENDING', 'PAID', 'VOIDED']) status?: 'PENDING' | 'PAID' | 'VOIDED';
  @IsOptional() @Bool() @IsBoolean() overdueOnly?: boolean;
  @IsOptional() @IsUUID() clientId?: string;
  @Page() limit?: number;
  @Cursor() cursor?: string;
}

export class VoidDto {
  @Trim() @IsString() @MinLength(1) @MaxLength(500) reason!: string;
}

export class PaymentsQueryDto {
  @IsOptional() @IsDateString({ strict: true }) from?: string;
  @IsOptional() @IsDateString({ strict: true }) to?: string;
  @IsOptional() @IsUUID() clientId?: string;
  @IsOptional() @IsUUID() paymentMethodId?: string;
  @IsOptional() @IsUUID() staffId?: string;
  @Page() limit?: number;
  @Cursor() cursor?: string;
}

interface ChargeRow {
  id: string;
  client_id: string;
  origin: string;
  enrollment_id: string | null;
  membership_id: string | null;
  amount: string;
  currency: string;
  due_at: Date | null;
  status: 'PENDING' | 'PAID' | 'VOIDED';
  payment_id: string | null;
  voided_at: Date | null;
  void_reason: string | null;
  terms: { terms?: { name?: string } } | null;
  created_at: Date;
  overdue: boolean;
}

const CHARGE_COLUMNS = `c.*, (c.status = 'PENDING' AND c.due_at IS NOT NULL AND c.due_at < now()) AS overdue`;

const chargeView = (r: ChargeRow) => ({
  chargeId: r.id,
  clientId: r.client_id,
  origin: r.origin,
  description: describe(r),
  amount: Number(r.amount),
  currency: r.currency,
  dueAt: r.due_at?.toISOString() ?? null,
  status: r.status,
  overdue: r.overdue,
  paymentId: r.payment_id,
  membershipId: r.membership_id,
  voidedAt: r.voided_at?.toISOString() ?? null,
  voidReason: r.void_reason,
  createdAt: r.created_at.toISOString(),
});

function describe(r: ChargeRow): string {
  if (r.origin === 'ENROLLMENT_FEE') return 'Inscripción';
  const plan = r.terms?.terms?.name;
  return r.origin === 'RENEWAL' ? `Renovación${plan ? ` - ${plan}` : ''}` : 'Membresía';
}

interface PaymentRow {
  id: string;
  client_id: string;
  payment_method_id: string;
  method_name: string;
  received_by_staff_id: string;
  amount: string;
  currency: string;
  paid_at: Date;
  receipt_number: number;
  reference: string | null;
  notes: string | null;
}

const paymentView = (r: PaymentRow) => ({
  paymentId: r.id,
  clientId: r.client_id,
  paymentMethodId: r.payment_method_id,
  paymentMethodName: r.method_name,
  receivedByStaffId: r.received_by_staff_id,
  amount: Number(r.amount),
  currency: r.currency,
  paidAt: r.paid_at.toISOString(),
  receiptNumber: r.receipt_number,
  reference: r.reference,
  notes: r.notes,
});

@Injectable()
export class ChargesService {
  constructor(private readonly deps: Dependencies) {}

  /** Outstanding first by due date when listing PENDING; otherwise newest first. */
  charges(s: Session, q: ChargesQueryDto) {
    const limit = q.limit ?? 50;
    const after = decodeCursor(q.cursor);
    const status = q.overdueOnly ? 'PENDING' : (q.status ?? null);
    return withTenant(s.tenantId, async (tx) => {
      const { rows } = await tx.query<ChargeRow>(
        `SELECT ${CHARGE_COLUMNS} FROM charges c
          WHERE ($1::text IS NULL OR c.status = $1)
            AND ($2::uuid IS NULL OR c.client_id = $2)
            AND (NOT $3::boolean OR (c.due_at IS NOT NULL AND c.due_at < now()))
            AND ($4::timestamptz IS NULL OR (c.created_at, c.id) < ($4, $5::uuid))
          ORDER BY c.created_at DESC, c.id DESC LIMIT $6`,
        [status, q.clientId ?? null, q.overdueOnly ?? false, after ? new Date(after[0]) : null, after?.[1] ?? null, limit + 1],
      );
      const page = rows.slice(0, limit);
      // Overdue first, so the front desk sees them on top (US4 AS-1).
      const items = page.map(chargeView).sort((a, b) => Number(b.overdue) - Number(a.overdue));
      const last = page[page.length - 1];
      return { items, nextCursor: rows.length > limit && last ? encodeCursor(last.created_at.toISOString(), last.id) : null };
    });
  }

  /** Clarification Q2, FR-021: only a pending renewal, with a reason; kept, announced, final. */
  void(s: Session, id: string, dto: VoidDto) {
    return withTenant(s.tenantId, async (tx) => {
      const { rows } = await tx.query<ChargeRow>(`SELECT ${CHARGE_COLUMNS} FROM charges c WHERE c.id = $1 FOR UPDATE`, [id]);
      const charge = rows[0];
      if (!charge) throw ApiError.notFound();
      if (charge.status !== 'PENDING' || charge.origin !== 'RENEWAL') {
        throw ApiError.conflict('charge-not-pending', 'Only a pending renewal can be voided');
      }
      await tx.query(
        `UPDATE charges SET status = 'VOIDED', voided_at = now(), voided_by_staff_id = $2, void_reason = $3, updated_at = now() WHERE id = $1`,
        [id, s.staffId, dto.reason],
      );
      await announce(tx, {
        tenantId: s.tenantId,
        eventType: 'billing.charge.voided',
        actorStaffId: s.staffId,
        payload: { chargeId: id, clientId: charge.client_id, reason: dto.reason },
      });
      const after = await tx.query<ChargeRow>(`SELECT ${CHARGE_COLUMNS} FROM charges c WHERE c.id = $1`, [id]);
      return chargeView(after.rows[0]);
    });
  }

  payments(s: Session, q: PaymentsQueryDto) {
    const limit = q.limit ?? 50;
    const after = decodeCursor(q.cursor);
    return withTenant(s.tenantId, async (tx) => {
      const { rows } = await tx.query<PaymentRow>(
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
    return withTenant(s.tenantId, async (tx) => {
      const p = await findPayment(tx, id);
      const charges = await settledBy(tx, id);
      return { ...paymentView(p), charges: charges.map(chargeView) };
    });
  }

  /**
   * The receipt (FR-027, research R-411): every figure from this service's own
   * records, so it is the same every time; the gym's and client's names are
   * labels read now, and left out if their owners cannot answer.
   */
  async receipt(s: Session, id: string) {
    const { p, charges } = await withTenant(s.tenantId, async (tx) => ({ p: await findPayment(tx, id), charges: await settledBy(tx, id) }));
    const [gymName, clientName, staffName] = await Promise.all([
      this.deps.gymName(s.tenantId),
      this.deps.personName(s.tenantId, 'clients', p.client_id),
      this.deps.personName(s.tenantId, 'staff', p.received_by_staff_id),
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

async function findPayment(tx: Tx, id: string): Promise<PaymentRow> {
  const { rows } = await tx.query<PaymentRow>(
    'SELECT p.*, m.name AS method_name FROM payments p JOIN payment_methods m ON m.id = p.payment_method_id WHERE p.id = $1', [id]);
  if (!rows[0]) throw ApiError.notFound();
  return rows[0];
}

async function settledBy(tx: Tx, paymentId: string): Promise<ChargeRow[]> {
  const { rows } = await tx.query<ChargeRow>(
    `SELECT ${CHARGE_COLUMNS} FROM charges c WHERE c.payment_id = $1 ORDER BY (c.origin = 'ENROLLMENT_FEE') DESC, c.created_at, c.id`,
    [paymentId],
  );
  return rows;
}

/** contracts/staff-api.md - charges and payments. */
@Controller('api/v1')
export class ChargesController {
  constructor(private readonly charges: ChargesService) {}

  @Get('charges')
  @RequiresPermission('payments.read')
  list(@Query() q: ChargesQueryDto, @Req() req: AuthenticatedRequest) {
    return this.charges.charges(req.auth, q);
  }

  @Get('clients/:clientId/charges')
  @RequiresPermission('payments.read')
  forClient(@Param('clientId', ParseUUIDPipe) clientId: string, @Query() q: ChargesQueryDto, @Req() req: AuthenticatedRequest) {
    return this.charges.charges(req.auth, { ...q, clientId });
  }

  @Post('charges/:id/void')
  @HttpCode(200)
  @RequiresPermission('memberships.write')
  void(@Param('id', ParseUUIDPipe) id: string, @Body() dto: VoidDto, @Req() req: AuthenticatedRequest) {
    return this.charges.void(req.auth, id, dto);
  }

  @Get('payments')
  @RequiresPermission('payments.read')
  payments(@Query() q: PaymentsQueryDto, @Req() req: AuthenticatedRequest) {
    return this.charges.payments(req.auth, q);
  }

  @Get('clients/:clientId/payments')
  @RequiresPermission('payments.read')
  clientPayments(@Param('clientId', ParseUUIDPipe) clientId: string, @Query() q: PaymentsQueryDto, @Req() req: AuthenticatedRequest) {
    return this.charges.payments(req.auth, { ...q, clientId });
  }

  @Get('payments/:id')
  @RequiresPermission('payments.read')
  payment(@Param('id', ParseUUIDPipe) id: string, @Req() req: AuthenticatedRequest) {
    return this.charges.payment(req.auth, id);
  }

  @Get('payments/:id/receipt')
  @RequiresPermission('payments.read')
  receipt(@Param('id', ParseUUIDPipe) id: string, @Req() req: AuthenticatedRequest) {
    return this.charges.receipt(req.auth, id);
  }
}

@Module({ controllers: [ChargesController], providers: [ChargesService] })
export class ChargesModule {}
