import { randomUUID } from 'node:crypto';
import type { EntityManager } from 'typeorm';
import { Injectable } from '@nestjs/common';
import { pgCode, pgConstraint } from '../common/concurrency';
import { ApiError } from '../common/errors/api-error';
import { CatalogClient } from '../clients/catalog.client';
import type { OperatingConfiguration } from '../clients/interfaces/operating-configuration.interface';
import type { PurchasableTerms } from '../clients/interfaces/purchasable-terms.interface';
import { OrganizationClient } from '../clients/organization.client';
import { PeopleClient } from '../clients/people.client';
import { TenantTransaction } from '../database/tenant-transaction.service';
import type { SoldTerms } from '../memberships/interfaces/new-membership.interface';
import { MembershipRecords } from '../memberships/membership-records.service';
import { OutboxService } from '../messaging/outbox.service';
import { Metrics } from '../observability/metrics';
import { membershipEnd } from '../pricing/duration';
import { fromCents, price, sqlMoney, toCents } from '../pricing/pricing';
import type { Session } from '../common/interfaces/session.interface';
import type { EnrollDto } from './dto/enroll.dto';
import type { PayDto } from './dto/pay.dto';
import type { QuoteDto } from './dto/quote.dto';
import type { RenewDto } from './dto/renew.dto';
import { IdempotencyService, requestHash } from './idempotency.service';
import type { IdempotentRequest } from './interfaces/idempotent-request.interface';
import type { Figures } from './interfaces/figures.interface';
import type { Stored } from './interfaces/stored-answer.interface';

/**
 * Selling (FR-001-FR-022, research R-404-R-407, R-415). Every external fact is
 * fetched first, in parallel; then one transaction writes everything the sale
 * is - or, on any failure, nothing. The races two receptionists can run are
 * settled by the database's constraints (research R-402), mapped here to the
 * reason the receptionist needs.
 */
interface Facts {
  readonly terms: PurchasableTerms;
  readonly config: OperatingConfiguration;
}

/** A renewal charge's `terms`: the sale as confirmed when it was raised (data-model.md). */
interface HeldTerms extends SoldTerms {
  readonly staffId: string;
}

const UNIQUE: Record<string, () => ApiError> = {
  enrollments_one_per_client: () => ApiError.conflict('already-enrolled', 'This client is already enrolled; renew instead'),
  memberships_one_active: () => ApiError.conflict('membership-still-active', 'The client already holds an active membership'),
  charges_one_pending: () => ApiError.conflict('renewal-pending', 'The client already has a renewal waiting to be paid'),
};

@Injectable()
export class SalesService {
  constructor(
    private readonly people: PeopleClient,
    private readonly organization: OrganizationClient,
    private readonly catalog: CatalogClient,
    private readonly metrics: Metrics,
    private readonly idempotency: IdempotencyService,
    private readonly records: MembershipRecords,
    private readonly outbox: OutboxService,
    private readonly transaction: TenantTransaction,
  ) {}

  async quote(session: Session, dto: QuoteDto): Promise<Figures> {
    const facts = await this.gather(session, dto);
    return figures(dto.kind, facts);
  }

  async enroll(session: Session, dto: EnrollDto, key: string): Promise<Stored> {
    const req = this.request(session, key, 'POST /api/v1/enrollments', dto);
    const stored = await this.idempotency.lookup(req);
    if (stored) return stored;

    const facts = await this.gather(session, dto);
    const fig = figures('ENROLLMENT', facts);
    assertConfirmed(dto.amount, fig);
    const now = new Date();
    const sold = soldTerms(facts, dto.branchId);
    const endsAt = membershipEnd(now, facts.terms.durationValue, facts.terms.durationUnit, facts.config.timezone);
    const feeCents = toCents(facts.config.enrollmentFee);
    const tenantId = session.tenantId;

    return this.sale('enrollment', req, async (em) => {
      const existing = await em.query<unknown[]>('SELECT 1 FROM enrollments WHERE client_id = $1', [dto.clientId]);
      if (existing.length) throw UNIQUE.enrollments_one_per_client();

      const enrollmentId = randomUUID();
      await em.query(
        `INSERT INTO enrollments (id, tenant_id, client_id, branch_id, enrollment_fee, currency, enrolled_at, created_by_staff_id, notes)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [enrollmentId, tenantId, dto.clientId, dto.branchId, sqlMoney(feeCents), facts.config.currency, now, session.staffId, dto.notes ?? null],
      );
      const membershipId = await this.records.insertMembership(em, {
        tenantId, clientId: dto.clientId, origin: 'ENROLLMENT', enrollmentId, previousMembershipId: null,
        staffId: session.staffId, sold, startsAt: now, endsAt,
      });
      const payment = await insertPayment(em, session, {
        clientId: dto.clientId, methodId: dto.paymentMethodId, amountCents: feeCents + sold.finalCents,
        currency: facts.config.currency, paidAt: now, reference: dto.reference, notes: dto.notes,
      });
      const charges: Array<{ origin: string; cents: number; enrollmentId?: string; membershipId?: string }> = [];
      if (feeCents > 0) charges.push({ origin: 'ENROLLMENT_FEE', cents: feeCents, enrollmentId });
      charges.push({ origin: 'MEMBERSHIP', cents: sold.finalCents, membershipId });

      await this.outbox.announce(em, { tenantId, eventType: 'billing.enrollment.completed', actorStaffId: session.staffId,
        payload: { enrollmentId, clientId: dto.clientId, branchId: dto.branchId, membershipId } });
      await this.outbox.announce(em, { tenantId, eventType: 'billing.membership.created', actorStaffId: session.staffId,
        payload: membershipPayload(membershipId, dto.clientId, sold, now, endsAt) });
      for (const c of charges) {
        const chargeId = randomUUID();
        await em.query(
          `INSERT INTO charges (id, tenant_id, client_id, origin, enrollment_id, membership_id, amount, currency, status, payment_id, created_by_staff_id)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'PAID', $9, $10)`,
          [chargeId, tenantId, dto.clientId, c.origin, c.enrollmentId ?? null, c.membershipId ?? null, sqlMoney(c.cents),
            facts.config.currency, payment.paymentId, session.staffId],
        );
        await this.announceCharge(em, session, chargeId, dto.clientId, c.cents, c.origin, null);
        await this.announceSettled(em, session, chargeId, payment.paymentId, dto.clientId);
      }
      await this.announcePayment(em, session, payment, dto.clientId);
      return { enrollmentId, membershipId, paymentId: payment.paymentId, receiptNumber: payment.receiptNumber };
    });
  }

  async renew(session: Session, dto: RenewDto, key: string): Promise<Stored> {
    if (!!dto.payNow === !!dto.onAccount) throw ApiError.badRequest(['payNow', 'onAccount']);
    const req = this.request(session, key, 'POST /api/v1/renewals', dto);
    const stored = await this.idempotency.lookup(req);
    if (stored) return stored;

    const facts = await this.gather(session, dto);
    const fig = figures('RENEWAL', facts);
    if (dto.payNow) assertConfirmed(dto.payNow.amount, fig);
    const now = new Date();
    const sold = soldTerms(facts, dto.branchId);
    const held: HeldTerms = { ...sold, staffId: session.staffId };
    const tenantId = session.tenantId;

    return this.sale('renewal', req, async (em) => {
      const enrolled = await em.query<unknown[]>('SELECT 1 FROM enrollments WHERE client_id = $1', [dto.clientId]);
      if (!enrolled.length) throw ApiError.conflict('not-enrolled', 'The client has no enrollment; enroll them first');

      if (dto.onAccount) {
        const rows = await em.query<{ ends_at: Date }[]>(
          `SELECT ends_at FROM memberships WHERE client_id = $1 AND status = 'ACTIVE'`, [dto.clientId]);
        const dueAt = dto.onAccount.dueAt ? new Date(dto.onAccount.dueAt) : (rows[0]?.ends_at ?? now);
        const chargeId = randomUUID();
        await em.query(
          `INSERT INTO charges (id, tenant_id, client_id, origin, amount, currency, terms, due_at, status, created_by_staff_id)
           VALUES ($1, $2, $3, 'RENEWAL', $4, $5, $6, $7, 'PENDING', $8)`,
          [chargeId, tenantId, dto.clientId, sqlMoney(sold.finalCents), sold.currency, JSON.stringify(held), dueAt, session.staffId],
        );
        await this.announceCharge(em, session, chargeId, dto.clientId, sold.finalCents, 'RENEWAL', dueAt);
        return { chargeId, dueAt: dueAt.toISOString() };
      }

      const pay = dto.payNow!;
      await this.refuseWhileActive(em, tenantId, dto.clientId);
      const endsAt = membershipEnd(now, facts.terms.durationValue, facts.terms.durationUnit, facts.config.timezone);
      const previous = await this.records.latestMembershipId(em, dto.clientId);
      const membershipId = await this.records.insertMembership(em, {
        tenantId, clientId: dto.clientId, origin: 'RENEWAL', enrollmentId: null, previousMembershipId: previous,
        staffId: session.staffId, sold, startsAt: now, endsAt,
      });
      const payment = await insertPayment(em, session, {
        clientId: dto.clientId, methodId: pay.paymentMethodId, amountCents: sold.finalCents, currency: sold.currency,
        paidAt: now, reference: pay.reference, notes: pay.notes,
      });
      const chargeId = randomUUID();
      await em.query(
        `INSERT INTO charges (id, tenant_id, client_id, origin, membership_id, amount, currency, terms, status, payment_id, created_by_staff_id)
         VALUES ($1, $2, $3, 'RENEWAL', $4, $5, $6, $7, 'PAID', $8, $9)`,
        [chargeId, tenantId, dto.clientId, membershipId, sqlMoney(sold.finalCents), sold.currency, JSON.stringify(held), payment.paymentId, session.staffId],
      );
      await this.outbox.announce(em, { tenantId, eventType: 'billing.membership.renewed', actorStaffId: session.staffId,
        payload: { ...membershipPayload(membershipId, dto.clientId, sold, now, endsAt), previousMembershipId: previous } });
      await this.announceCharge(em, session, chargeId, dto.clientId, sold.finalCents, 'RENEWAL', null);
      await this.announceSettled(em, session, chargeId, payment.paymentId, dto.clientId);
      await this.announcePayment(em, session, payment, dto.clientId);
      return { membershipId, chargeId, paymentId: payment.paymentId, receiptNumber: payment.receiptNumber };
    });
  }

  /** Pays pending renewal charges; each becomes its membership now, from the terms it holds (FR-017, Q1). */
  async pay(session: Session, dto: PayDto, key: string): Promise<Stored> {
    const req = this.request(session, key, 'POST /api/v1/payments', dto);
    const stored = await this.idempotency.lookup(req);
    if (stored) return stored;

    // Settling is a sale: the client must still be active, and the dates use today's timezone.
    const [, config] = await settledInOrder([
      this.people.activeClient(session.tenantId, dto.clientId),
      this.organization.configuration(session.token),
    ] as const);
    const now = new Date();
    const tenantId = session.tenantId;

    return this.sale('payment', req, async (em) => {
      const rows = await em.query<{ id: string; client_id: string; origin: string; status: string; amount: string; currency: string; terms: HeldTerms | null }[]>(
        'SELECT id, client_id, origin, status, amount, currency, terms FROM charges WHERE id = ANY($1::uuid[]) ORDER BY created_at, id FOR UPDATE',
        [dto.chargeIds],
      );
      if (rows.length !== dto.chargeIds.length) throw ApiError.notFound();
      if (rows.some((c) => c.client_id !== dto.clientId)) {
        throw ApiError.unprocessable('charge-of-another-client', 'Every charge in one payment must be this client\'s');
      }
      if (rows.some((c) => c.status !== 'PENDING')) throw ApiError.conflict('charge-not-pending', 'A charge is already paid or voided');
      const currencies = new Set(rows.map((c) => c.currency));
      if (currencies.size !== 1) throw ApiError.unprocessable('mixed-currency', 'These charges are in different currencies');
      const owed = rows.reduce((sum, c) => sum + toCents(c.amount), 0);
      if (toCents(dto.amount) !== owed) {
        throw new ApiError(422, 'amount-mismatch', 'A payment is exactly what its charges owe', undefined, [], { owed: fromCents(owed) });
      }

      await this.refuseWhileActive(em, tenantId, dto.clientId);
      const payment = await insertPayment(em, session, {
        clientId: dto.clientId, methodId: dto.paymentMethodId, amountCents: owed, currency: rows[0].currency,
        paidAt: now, reference: dto.reference, notes: dto.notes,
      });
      const membershipIds: string[] = [];
      for (const charge of rows) {
        const held = charge.terms!;
        const endsAt = membershipEnd(now, held.terms.durationValue, held.terms.durationUnit, config.timezone);
        const previous = await this.records.latestMembershipId(em, dto.clientId);
        const membershipId = await this.records.insertMembership(em, {
          tenantId, clientId: dto.clientId, origin: 'RENEWAL', enrollmentId: null, previousMembershipId: previous,
          staffId: session.staffId, sold: held, startsAt: now, endsAt,
        });
        membershipIds.push(membershipId);
        await em.query(
          `UPDATE charges SET status = 'PAID', payment_id = $2, membership_id = $3, updated_at = now() WHERE id = $1`,
          [charge.id, payment.paymentId, membershipId],
        );
        await this.outbox.announce(em, { tenantId, eventType: 'billing.membership.renewed', actorStaffId: session.staffId,
          payload: { ...membershipPayload(membershipId, dto.clientId, held, now, endsAt), previousMembershipId: previous } });
        await this.announceSettled(em, session, charge.id, payment.paymentId, dto.clientId);
      }
      await this.announcePayment(em, session, payment, dto.clientId);
      return { paymentId: payment.paymentId, receiptNumber: payment.receiptNumber, membershipIds };
    });
  }

  /** Catalog C9, for the sale form. */
  branchPlans(session: Session, branchId: string, limit?: number, cursor?: string): Promise<Record<string, unknown>> {
    const qs = new URLSearchParams({ ...(limit ? { limit: String(limit) } : {}), ...(cursor ? { cursor } : {}) }).toString();
    return this.catalog.branchPlans(session.tenantId, branchId, qs ? `?${qs}` : '');
  }

  private async gather(session: Session, dto: { clientId: string; branchId: string; planId: string; code?: string }): Promise<Facts> {
    const [, , config, terms] = await settledInOrder([
      this.people.activeClient(session.tenantId, dto.clientId),
      this.organization.activeBranch(dto.branchId, session.token),
      this.organization.configuration(session.token),
      this.catalog.terms(session.tenantId, dto.planId, dto.branchId, dto.code, new Date()),
    ] as const);
    return { terms, config };
  }

  private request(session: Session, key: string, route: string, body: unknown): IdempotentRequest {
    return { tenantId: session.tenantId, key, hash: requestHash(route, body) };
  }

  /** One transaction: claim the key, do the work, store the answer. A constraint's refusal becomes its reason. */
  private async sale(kind: 'enrollment' | 'renewal' | 'payment', req: IdempotentRequest, work: (em: EntityManager) => Promise<unknown>): Promise<Stored> {
    try {
      const result = await this.transaction.run(req.tenantId, async (em) => {
        const stored = await this.idempotency.claim(em, req);
        if (stored) return stored;
        const body = await work(em);
        await this.idempotency.record(em, req, 201, body);
        return { status: 201, body };
      });
      this.metrics.sale(kind, 'ok');
      return result;
    } catch (err) {
      const constraint = pgCode(err) === '23505' ? pgConstraint(err) : undefined;
      const mapped = constraint ? UNIQUE[constraint]?.() : undefined;
      const final = mapped ?? err;
      this.metrics.sale(kind, final instanceof ApiError ? final.slug : 'error');
      throw final;
    }
  }

  /** A renewal is paid only when the client holds no active membership. */
  private async refuseWhileActive(em: EntityManager, tenantId: string, clientId: string): Promise<void> {
    const active = await this.records.lockActive(em, tenantId, clientId);
    if (active) {
      throw ApiError.conflict('membership-still-active', 'A renewal is paid once the current membership is over', {
        endsAt: active.ends_at.toISOString(),
      });
    }
  }

  private announceCharge(em: EntityManager, s: Session, chargeId: string, clientId: string, cents: number, origin: string, dueAt: Date | null) {
    return this.outbox.announce(em, { tenantId: s.tenantId, eventType: 'billing.charge.created', actorStaffId: s.staffId,
      payload: { chargeId, clientId, amount: fromCents(cents), origin, dueAt: dueAt?.toISOString() ?? null } });
  }

  private announceSettled(em: EntityManager, s: Session, chargeId: string, paymentId: string, clientId: string) {
    return this.outbox.announce(em, { tenantId: s.tenantId, eventType: 'billing.charge.settled', actorStaffId: s.staffId,
      payload: { chargeId, paymentId, clientId } });
  }

  private announcePayment(em: EntityManager, s: Session, p: PaymentRecord, clientId: string) {
    return this.outbox.announce(em, { tenantId: s.tenantId, eventType: 'billing.payment.registered', actorStaffId: s.staffId,
      payload: { paymentId: p.paymentId, clientId, amount: fromCents(p.amountCents), paymentMethodName: p.methodName, receiptNumber: p.receiptNumber } });
  }
}

/**
 * Waits for every check, then reports the first failure in the order given -
 * client, branch, configuration, plan - so the same sale is refused for the same
 * reason every time, whichever dependency answered first (found by the 008
 * platform walk: a closed branch that also did not offer the plan was refused
 * as either, at random).
 */
async function settledInOrder<T extends readonly Promise<unknown>[]>(calls: T): Promise<{ -readonly [K in keyof T]: Awaited<T[K]> }> {
  const settled = await Promise.allSettled(calls);
  const failed = settled.find((r): r is PromiseRejectedResult => r.status === 'rejected');
  if (failed) throw failed.reason;
  return settled.map((r) => (r as PromiseFulfilledResult<unknown>).value) as { -readonly [K in keyof T]: Awaited<T[K]> };
}

function figures(kind: 'ENROLLMENT' | 'RENEWAL', { terms, config }: Facts): Figures {
  const p = price(terms.basePrice, terms.promotion);
  const feeCents = kind === 'ENROLLMENT' ? toCents(config.enrollmentFee) : 0;
  return {
    basePrice: fromCents(p.baseCents),
    discountAmount: fromCents(p.discountCents),
    finalPrice: fromCents(p.finalCents),
    enrollmentFee: fromCents(feeCents),
    total: fromCents(feeCents + p.finalCents),
    currency: config.currency,
    promotion: terms.promotion,
    offeredBranchIds: terms.offeredBranchIds,
  };
}

/** The receptionist confirmed `amount`; anything else is a price nobody showed them (research R-415). */
function assertConfirmed(amount: number, fig: Figures): void {
  if (toCents(amount) !== toCents(fig.total)) {
    throw ApiError.conflict('amount-changed', 'The price changed since it was shown', { figures: fig });
  }
}

function soldTerms({ terms, config }: Facts, branchId: string): SoldTerms {
  const p = price(terms.basePrice, terms.promotion);
  return { terms, branchId, discountCents: p.discountCents, finalCents: p.finalCents, currency: config.currency };
}

interface PaymentRecord {
  readonly paymentId: string;
  readonly receiptNumber: number;
  readonly amountCents: number;
  readonly methodName: string;
}

async function insertPayment(
  em: EntityManager,
  session: Session,
  p: { clientId: string; methodId: string; amountCents: number; currency: string; paidAt: Date; reference?: string; notes?: string },
): Promise<PaymentRecord> {
  const method = await em.query<{ name: string; status: string }[]>('SELECT name, status FROM payment_methods WHERE id = $1', [p.methodId]);
  if (method[0]?.status !== 'ACTIVE') {
    throw ApiError.unprocessable('payment-method-not-active', 'The payment method does not exist in this gym or is not active');
  }
  // Gapless per gym: the counter rolls back with the payment (research R-411).
  const counter = await em.query<{ last_number: number }[]>(
    `INSERT INTO receipt_counters (tenant_id, last_number) VALUES ($1, 1)
     ON CONFLICT (tenant_id) DO UPDATE SET last_number = receipt_counters.last_number + 1 RETURNING last_number`,
    [session.tenantId],
  );
  const paymentId = randomUUID();
  const receiptNumber = counter[0].last_number;
  await em.query(
    `INSERT INTO payments (id, tenant_id, client_id, payment_method_id, received_by_staff_id, amount, currency, paid_at, receipt_number, reference, notes)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
    [paymentId, session.tenantId, p.clientId, p.methodId, session.staffId, sqlMoney(p.amountCents), p.currency, p.paidAt,
      receiptNumber, p.reference ?? null, p.notes ?? null],
  );
  return { paymentId, receiptNumber, amountCents: p.amountCents, methodName: method[0].name };
}

function membershipPayload(membershipId: string, clientId: string, sold: SoldTerms, startsAt: Date, endsAt: Date) {
  return {
    membershipId,
    clientId,
    planId: sold.terms.planId,
    startsAt: startsAt.toISOString(),
    endsAt: endsAt.toISOString(),
    finalPrice: fromCents(sold.finalCents),
  };
}
