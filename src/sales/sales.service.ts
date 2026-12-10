import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { type EntityManager, In } from 'typeorm';
import { Charge } from '../charges/entities/charge.entity';
import { Payment } from '../charges/entities/payment.entity';
import { Enrollment } from '../memberships/entities/enrollment.entity';
import { Membership } from '../memberships/entities/membership.entity';
import { PaymentMethod } from '../payment-methods/entities/payment-method.entity';
import { pgCode, pgConstraint } from '../common/concurrency';
import { ApiError } from '../common/errors/api-error';
import { TenantTransaction } from '../database/tenant-transaction.service';
import type { SoldTerms } from '../memberships/interfaces/new-membership.interface';
import { MembershipRecords } from '../memberships/membership-records.service';
import { OutboxService } from '../messaging/outbox.service';
import { Metrics } from '../observability/metrics';
import { membershipEnd } from '../pricing/duration';
import { fromCents, price, toCents } from '../pricing/pricing';
import type { Session } from '../common/interfaces/session.interface';
import type { EnrollDto } from './dto/enroll.dto';
import type { PayDto } from './dto/pay.dto';
import type { QuoteDto } from './dto/quote.dto';
import type { RenewDto } from './dto/renew.dto';
import { IdempotencyService, requestHash } from './idempotency.service';
import type { IdempotentRequest } from './interfaces/idempotent-request.interface';
import type { Figures } from './interfaces/figures.interface';
import type { Facts } from './interfaces/sale-facts.interface';
import { SaleFacts } from './sale-facts.service';
import type { Stored } from './interfaces/stored-answer.interface';
import { Quote } from './entities/quote.entity';

/** How long a quote holds its figures (research R-417). */
const QUOTE_HOLD_MS = 30 * 60 * 1000;

/** A renewal charge's `terms`: the sale as confirmed when it was raised. */
interface HeldTerms extends SoldTerms {
  readonly staffId: string;
}

const UNIQUE: Record<string, () => ApiError> = {
  enrollments_one_per_client: () => ApiError.conflict('already-enrolled', 'This client is already enrolled; renew instead'),
  memberships_one_active: () => ApiError.conflict('membership-still-active', 'The client already holds an active membership'),
  charges_one_pending: () => ApiError.conflict('renewal-pending', 'The client already has a renewal waiting to be paid'),
};

/**
 * Selling. A sale cites a quote and records exactly its figures (R-417). Every
 * external fact is fetched first, in parallel; then one transaction locks and
 * uses the quote and writes everything the sale is - or, on any failure,
 * nothing. The races two receptionists can run are settled by the quote's row
 * lock and the database's constraints, mapped here to the reason the
 * receptionist needs.
 */
@Injectable()
export class SalesService {
  constructor(
    private readonly facts: SaleFacts,
    private readonly metrics: Metrics,
    private readonly idempotency: IdempotencyService,
    private readonly records: MembershipRecords,
    private readonly outbox: OutboxService,
    private readonly transaction: TenantTransaction,
  ) {}

  /** The figures while the sale is chosen; records nothing. */
  async preview(session: Session, dto: QuoteDto): Promise<Figures> {
    return figures(dto.kind, await this.facts.forSale(session, dto));
  }

  /** Going to charge: the same figures, recorded and held for 30 minutes for one sale. */
  async quote(session: Session, dto: QuoteDto): Promise<{ quoteId: string; expiresAt: string } & Figures> {
    const facts = await this.facts.forSale(session, dto);
    const fig = figures(dto.kind, facts);
    const quoteId = randomUUID();
    const createdAt = new Date();
    const expiresAt = new Date(createdAt.getTime() + QUOTE_HOLD_MS);
    await this.transaction.run(session.tenantId, (em) => em.insert(Quote, {
      id: quoteId, tenantId: session.tenantId, kind: dto.kind, clientId: dto.clientId, branchId: dto.branchId,
      planId: dto.planId, code: dto.code ?? null,
      terms: { terms: facts.terms, basePrice: fig.basePrice, discountAmount: fig.discountAmount, finalPrice: fig.finalPrice },
      enrollmentFee: fig.enrollmentFee, total: fig.total, currency: fig.currency, createdByStaffId: session.staffId,
      createdAt, expiresAt,
    }));
    return { quoteId, expiresAt: expiresAt.toISOString(), ...fig };
  }

  async enroll(session: Session, dto: EnrollDto, key: string): Promise<Stored> {
    const req = this.request(session, key, 'POST /api/v1/enrollments', dto);
    const stored = await this.idempotency.lookup(req);
    if (stored) return stored;

    const quote = await this.quoted(session, dto.quoteId, 'ENROLLMENT', dto.amount);
    // Still sold there: Catalog asked without the code - the price and promotion are the quote's.
    const { config } = await this.facts.forSale(session, { clientId: quote.clientId, branchId: quote.branchId, planId: quote.planId });
    const now = new Date();
    const sold = soldFrom(quote);
    const endsAt = membershipEnd(now, sold.terms.durationValue, sold.terms.durationUnit, config.timezone);
    const feeCents = toCents(quote.enrollmentFee);
    const tenantId = session.tenantId;
    const { clientId, branchId } = quote;

    return this.sale('enrollment', req, async (em) => {
      const enrollmentId = randomUUID();
      await useQuote(em, dto.quoteId, 'ENROLLMENT', dto.amount, enrollmentId);
      if (await em.existsBy(Enrollment, { clientId })) throw UNIQUE.enrollments_one_per_client();

      await em.insert(Enrollment, {
        id: enrollmentId, tenantId, clientId, branchId, enrollmentFee: fromCents(feeCents),
        currency: sold.currency, enrolledAt: now, createdByStaffId: session.staffId, notes: dto.notes ?? null,
      });
      const membershipId = await this.records.insertMembership(em, {
        tenantId, clientId, origin: 'ENROLLMENT', enrollmentId, previousMembershipId: null,
        staffId: session.staffId, sold, startsAt: now, endsAt,
      });
      const payment = await insertPayment(em, session, {
        clientId, methodId: dto.paymentMethodId, amountCents: feeCents + sold.finalCents,
        currency: sold.currency, paidAt: now, reference: dto.reference, notes: dto.notes,
      });
      const charges: Array<{ origin: 'ENROLLMENT_FEE' | 'MEMBERSHIP'; cents: number; enrollmentId?: string; membershipId?: string }> = [];
      if (feeCents > 0) charges.push({ origin: 'ENROLLMENT_FEE', cents: feeCents, enrollmentId });
      charges.push({ origin: 'MEMBERSHIP', cents: sold.finalCents, membershipId });

      await this.outbox.announce(em, { tenantId, eventType: 'billing.enrollment.completed', actorStaffId: session.staffId,
        payload: { enrollmentId, clientId, branchId, membershipId } });
      await this.outbox.announce(em, { tenantId, eventType: 'billing.membership.created', actorStaffId: session.staffId,
        payload: membershipPayload(membershipId, clientId, sold, now, endsAt) });
      for (const c of charges) {
        const chargeId = randomUUID();
        await em.insert(Charge, {
          id: chargeId, tenantId, clientId, origin: c.origin, enrollmentId: c.enrollmentId ?? null,
          membershipId: c.membershipId ?? null, amount: fromCents(c.cents), currency: sold.currency, status: 'PAID',
          paymentId: payment.paymentId, createdByStaffId: session.staffId,
        });
        await this.announceCharge(em, session, chargeId, clientId, c.cents, c.origin, null);
        await this.announceSettled(em, session, chargeId, payment.paymentId, clientId);
      }
      await this.announcePayment(em, session, payment, clientId);
      return { enrollmentId, membershipId, paymentId: payment.paymentId, receiptNumber: payment.receiptNumber };
    });
  }

  async renew(session: Session, dto: RenewDto, key: string): Promise<Stored> {
    if (!!dto.payNow === !!dto.onAccount) throw ApiError.badRequest(['payNow', 'onAccount']);
    const req = this.request(session, key, 'POST /api/v1/renewals', dto);
    const stored = await this.idempotency.lookup(req);
    if (stored) return stored;

    const quote = await this.quoted(session, dto.quoteId, 'RENEWAL', dto.payNow?.amount);
    // Still sold there: Catalog asked without the code - the price and promotion are the quote's.
    const { config } = await this.facts.forSale(session, { clientId: quote.clientId, branchId: quote.branchId, planId: quote.planId });
    const now = new Date();
    const sold = soldFrom(quote);
    const held: HeldTerms = { ...sold, staffId: session.staffId };
    const tenantId = session.tenantId;
    const { clientId } = quote;

    return this.sale('renewal', req, async (em) => {
      const chargeId = randomUUID();
      await useQuote(em, dto.quoteId, 'RENEWAL', dto.payNow?.amount, chargeId);
      if (!(await em.existsBy(Enrollment, { clientId }))) {
        throw ApiError.conflict('not-enrolled', 'The client has no enrollment; enroll them first');
      }

      if (dto.onAccount) {
        const active = await em.findOne(Membership, { select: { endsAt: true }, where: { clientId, status: 'ACTIVE' } });
        const dueAt = dto.onAccount.dueAt ? new Date(dto.onAccount.dueAt) : (active?.endsAt ?? now);
        await em.insert(Charge, {
          id: chargeId, tenantId, clientId, origin: 'RENEWAL', amount: fromCents(sold.finalCents),
          currency: sold.currency, terms: held, dueAt, status: 'PENDING', createdByStaffId: session.staffId,
        });
        await this.announceCharge(em, session, chargeId, clientId, sold.finalCents, 'RENEWAL', dueAt);
        return { chargeId, dueAt: dueAt.toISOString() };
      }

      const pay = dto.payNow!;
      await this.refuseWhileActive(em, tenantId, clientId);
      const endsAt = membershipEnd(now, sold.terms.durationValue, sold.terms.durationUnit, config.timezone);
      const previous = await this.records.latestMembershipId(em, clientId);
      const membershipId = await this.records.insertMembership(em, {
        tenantId, clientId, origin: 'RENEWAL', enrollmentId: null, previousMembershipId: previous,
        staffId: session.staffId, sold, startsAt: now, endsAt,
      });
      const payment = await insertPayment(em, session, {
        clientId, methodId: pay.paymentMethodId, amountCents: sold.finalCents, currency: sold.currency,
        paidAt: now, reference: pay.reference, notes: pay.notes,
      });
      await em.insert(Charge, {
        id: chargeId, tenantId, clientId, origin: 'RENEWAL', membershipId, amount: fromCents(sold.finalCents),
        currency: sold.currency, terms: held, status: 'PAID', paymentId: payment.paymentId, createdByStaffId: session.staffId,
      });
      await this.outbox.announce(em, { tenantId, eventType: 'billing.membership.renewed', actorStaffId: session.staffId,
        payload: { ...membershipPayload(membershipId, clientId, sold, now, endsAt), previousMembershipId: previous } });
      await this.announceCharge(em, session, chargeId, clientId, sold.finalCents, 'RENEWAL', null);
      await this.announceSettled(em, session, chargeId, payment.paymentId, clientId);
      await this.announcePayment(em, session, payment, clientId);
      return { membershipId, chargeId, paymentId: payment.paymentId, receiptNumber: payment.receiptNumber };
    });
  }

  /** Pays pending renewal charges; each becomes its membership now, from the terms it holds. */
  async pay(session: Session, dto: PayDto, key: string): Promise<Stored> {
    const req = this.request(session, key, 'POST /api/v1/payments', dto);
    const stored = await this.idempotency.lookup(req);
    if (stored) return stored;

    const config = await this.facts.forPayment(session, dto.clientId);
    const now = new Date();
    const tenantId = session.tenantId;

    return this.sale('payment', req, async (em) => {
      const rows = await em.find(Charge, {
        select: { id: true, clientId: true, origin: true, status: true, amount: true, currency: true, terms: true },
        where: { id: In(dto.chargeIds) },
        order: { createdAt: 'ASC', id: 'ASC' },
        lock: { mode: 'pessimistic_write' },
      });
      if (rows.length !== dto.chargeIds.length) throw ApiError.notFound();
      if (rows.some((c) => c.clientId !== dto.clientId)) {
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
        const held = charge.terms as HeldTerms;
        const endsAt = membershipEnd(now, held.terms.durationValue, held.terms.durationUnit, config.timezone);
        const previous = await this.records.latestMembershipId(em, dto.clientId);
        const membershipId = await this.records.insertMembership(em, {
          tenantId, clientId: dto.clientId, origin: 'RENEWAL', enrollmentId: null, previousMembershipId: previous,
          staffId: session.staffId, sold: held, startsAt: now, endsAt,
        });
        membershipIds.push(membershipId);
        await em.update(Charge, { id: charge.id }, { status: 'PAID', paymentId: payment.paymentId, membershipId, updatedAt: () => 'now()' });
        await this.outbox.announce(em, { tenantId, eventType: 'billing.membership.renewed', actorStaffId: session.staffId,
          payload: { ...membershipPayload(membershipId, dto.clientId, held, now, endsAt), previousMembershipId: previous } });
        await this.announceSettled(em, session, charge.id, payment.paymentId, dto.clientId);
      }
      await this.announcePayment(em, session, payment, dto.clientId);
      return { paymentId: payment.paymentId, receiptNumber: payment.receiptNumber, membershipIds };
    });
  }

  /**
   * The cited quote, read before any outbound call so the sale knows what it
   * sells, and refused early when it cannot serve. Whether it was used is
   * judged only under its lock: a retry under the same key must reach the
   * first answer, not "used" by itself.
   */
  private async quoted(session: Session, quoteId: string, kind: Quote['kind'], amount: number | undefined): Promise<Quote> {
    const quote = await this.transaction.run(session.tenantId, (em) => em.findOneBy(Quote, { id: quoteId }));
    if (!quote) throw ApiError.notFound();
    refuseQuote({ ...quote, usedAt: null }, kind, amount);
    return quote;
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
        endsAt: active.endsAt.toISOString(),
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

/** Locks the quote, refuses it if it cannot serve this sale, and marks it used by `usedById`. */
async function useQuote(em: EntityManager, quoteId: string, kind: Quote['kind'], amount: number | undefined, usedById: string): Promise<void> {
  const quote = await em.findOne(Quote, { where: { id: quoteId }, lock: { mode: 'pessimistic_write' } });
  if (!quote) throw ApiError.notFound();
  refuseQuote(quote, kind, amount);
  await em.update(Quote, { id: quoteId }, { usedAt: () => 'now()', usedById });
}

function refuseQuote(quote: Quote, kind: Quote['kind'], amount: number | undefined): void {
  if (quote.kind !== kind) throw ApiError.unprocessable('quote-mismatch', 'The quote is for another kind of sale');
  if (quote.usedAt) throw ApiError.conflict('quote-used', 'The quote was already used by another sale');
  if (quote.expiresAt.getTime() <= Date.now()) throw ApiError.conflict('quote-expired', 'The quote has expired; quote again');
  // The amount taken is the quote's total; anything else is a client defect, not a price change.
  if (amount !== undefined && toCents(amount) !== toCents(quote.total)) {
    throw ApiError.unprocessable('amount-mismatch', 'The amount is not the quote\'s total');
  }
}

/** What the quote fixed, as the sale records it. */
function soldFrom(quote: Quote): SoldTerms {
  const t = quote.terms;
  return {
    terms: t.terms, branchId: quote.branchId, discountCents: toCents(t.discountAmount), finalCents: toCents(t.finalPrice),
    currency: quote.currency,
  };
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
  const method = await em.findOne(PaymentMethod, { select: { name: true, status: true }, where: { id: p.methodId } });
  if (method?.status !== 'ACTIVE') {
    throw ApiError.unprocessable('payment-method-not-active', 'The payment method does not exist in this gym or is not active');
  }
  // Gapless per gym: the counter rolls back with the payment. Hand-written because
  // the increment must read the row's own value in the same statement as the upsert.
  const counter = await em.query<{ last_number: number }[]>(
    `INSERT INTO receipt_counters (tenant_id, last_number) VALUES ($1, 1)
     ON CONFLICT (tenant_id) DO UPDATE SET last_number = receipt_counters.last_number + 1 RETURNING last_number`,
    [session.tenantId],
  );
  const paymentId = randomUUID();
  const receiptNumber = counter[0].last_number;
  await em.insert(Payment, {
    id: paymentId, tenantId: session.tenantId, clientId: p.clientId, paymentMethodId: p.methodId, receivedByStaffId: session.staffId,
    amount: fromCents(p.amountCents), currency: p.currency, paidAt: p.paidAt, receiptNumber, reference: p.reference ?? null,
    notes: p.notes ?? null,
  });
  return { paymentId, receiptNumber, amountCents: p.amountCents, methodName: method.name };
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
