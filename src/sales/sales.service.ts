import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { type EntityManager, In } from 'typeorm';
import { Charge } from '../charges/entities/charge.entity';
import { Enrollment } from '../memberships/entities/enrollment.entity';
import { Membership } from '../memberships/entities/membership.entity';
import { pgCode, pgConstraint } from '../common/concurrency';
import { ApiError } from '../common/errors/api-error';
import { TenantTransaction } from '../database/tenant-transaction.service';
import type { SoldTerms } from '../memberships/interfaces/new-membership.interface';
import { MembershipRecords } from '../memberships/membership-records.service';
import { Metrics } from '../observability/metrics';
import { membershipEnd } from '../pricing/duration';
import { fromCents, toCents } from '../pricing/pricing';
import { OrderRecords } from '../orders/order-records.service';
import { orderStatus } from '../orders/order-status';
import { Order } from '../orders/entities/order.entity';
import type { Session } from '../common/interfaces/session.interface';
import type { EnrollDto } from './dto/enroll.dto';
import type { PayDto } from './dto/pay.dto';
import type { QuoteDto } from './dto/quote.dto';
import type { RenewDto } from './dto/renew.dto';
import { IdempotencyService, requestHash } from './idempotency.service';
import type { IdempotentRequest } from './interfaces/idempotent-request.interface';
import type { Figures } from './interfaces/figures.interface';
import type { PaidSale } from './interfaces/paid-sale.interface';
import type { QuotedTerms } from './interfaces/quoted-terms.interface';
import { SaleFacts } from './sale-facts.service';
import { SaleRecords } from './sale-records.service';
import { figures, orderFigures, soldFrom } from './figures';
import type { Stored } from './interfaces/stored-answer.interface';
import { Quote } from './entities/quote.entity';

const QUOTE_HOLD_MS = 30 * 60 * 1000;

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
    private readonly facts: SaleFacts,
    private readonly metrics: Metrics,
    private readonly idempotency: IdempotencyService,
    private readonly records: MembershipRecords,
    private readonly sales: SaleRecords,
    private readonly orders: OrderRecords,
    private readonly transaction: TenantTransaction,
  ) {}

  async preview(session: Session, dto: QuoteDto): Promise<Figures> {
    return (await this.priced(session, dto)).figures;
  }

  async quote(session: Session, dto: QuoteDto): Promise<{ quoteId: string; expiresAt: string } & Figures> {
    const { figures: fig, terms, planId, branchId } = await this.priced(session, dto);
    const quoteId = randomUUID();
    const createdAt = new Date();
    const expiresAt = new Date(createdAt.getTime() + QUOTE_HOLD_MS);
    await this.transaction.run(session.tenantId, (em) => em.insert(Quote, {
      id: quoteId, tenantId: session.tenantId, kind: dto.kind, clientId: dto.clientId, branchId, planId, code: dto.code ?? null, terms,
      enrollmentFee: fig.enrollmentFee, total: fig.total, currency: fig.currency, orderId: dto.orderId ?? null,
      createdByStaffId: session.staffId, createdAt, expiresAt,
    }));
    return { quoteId, expiresAt: expiresAt.toISOString(), ...fig };
  }

  async enroll(session: Session, dto: EnrollDto, key: string): Promise<Stored> {
    const req = this.request(session, key, 'POST /api/v1/enrollments', dto);
    const stored = await this.idempotency.lookup(req);
    if (stored) return stored;

    const quote = await this.quoted(session, dto.quoteId, 'ENROLLMENT', dto.amount);
    const { config } = await this.facts.forSale(session, { clientId: quote.clientId, branchId: quote.branchId, planId: quote.planId });
    const now = new Date();
    const sold = soldFrom(quote);
    const endsAt = membershipEnd(now, sold.terms.durationValue, sold.terms.durationUnit, config.timezone);
    const tenantId = session.tenantId;
    const { clientId, branchId } = quote;

    return this.sale('enrollment', req, async (em) => {
      const enrollmentId = randomUUID();
      await this.takeOver(em, clientId);
      await useQuote(em, dto.quoteId, 'ENROLLMENT', dto.amount, enrollmentId);
      if (await em.existsBy(Enrollment, { clientId })) throw UNIQUE.enrollments_one_per_client();
      const paid: PaidSale = {
        tenantId, maker: session, clientId, branchId, sold, startsAt: now, endsAt, methodId: dto.paymentMethodId, paidAt: now,
        reference: dto.reference, notes: dto.notes,
      };
      return this.sales.enroll(em, paid, enrollmentId, toCents(quote.enrollmentFee));
    });
  }

  async renew(session: Session, dto: RenewDto, key: string): Promise<Stored> {
    if (!!dto.payNow === !!dto.onAccount) throw ApiError.badRequest(['payNow', 'onAccount']);
    const req = this.request(session, key, 'POST /api/v1/renewals', dto);
    const stored = await this.idempotency.lookup(req);
    if (stored) return stored;

    const quote = await this.quoted(session, dto.quoteId, 'RENEWAL', dto.payNow?.amount);
    const { config } = await this.facts.forSale(session, { clientId: quote.clientId, branchId: quote.branchId, planId: quote.planId });
    const now = new Date();
    const sold = soldFrom(quote);
    const held: HeldTerms = { ...sold, staffId: session.staffId };
    const tenantId = session.tenantId;
    const { clientId } = quote;

    return this.sale('renewal', req, async (em) => {
      const chargeId = randomUUID();
      await this.takeOver(em, clientId);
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
        await this.sales.announceCharge(em, { tenantId, maker: session }, chargeId, clientId, sold.finalCents, 'RENEWAL', dueAt);
        return { chargeId, dueAt: dueAt.toISOString() };
      }

      const pay = dto.payNow!;
      await this.refuseWhileActive(em, tenantId, clientId);
      const endsAt = membershipEnd(now, sold.terms.durationValue, sold.terms.durationUnit, config.timezone);
      const paid: PaidSale = {
        tenantId, maker: session, clientId, branchId: quote.branchId, sold, startsAt: now, endsAt, methodId: pay.paymentMethodId, paidAt: now,
        reference: pay.reference, notes: pay.notes,
      };
      return this.sales.renew(em, paid, chargeId);
    });
  }

  async pay(session: Session, dto: PayDto, key: string): Promise<Stored> {
    const req = this.request(session, key, 'POST /api/v1/payments', dto);
    const stored = await this.idempotency.lookup(req);
    if (stored) return stored;

    const config = await this.facts.forPayment(session, dto.clientId);
    const now = new Date();
    const tenantId = session.tenantId;

    return this.sale('payment', req, async (em) => {
      await this.takeOver(em, dto.clientId);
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
      const by = { tenantId, maker: session };
      const payment = await this.sales.pay(em, {
        ...by, clientId: dto.clientId, methodId: dto.paymentMethodId, sold: { currency: rows[0].currency },
        paidAt: now, reference: dto.reference, notes: dto.notes,
      }, owed);
      const membershipIds: string[] = [];
      for (const charge of rows) {
        const held = charge.terms as HeldTerms;
        const endsAt = membershipEnd(now, held.terms.durationValue, held.terms.durationUnit, config.timezone);
        const previous = await this.records.latestMembershipId(em, dto.clientId);
        const membershipId = await this.records.insertMembership(em, {
          tenantId, clientId: dto.clientId, origin: 'RENEWAL', enrollmentId: null, previousMembershipId: previous,
          staffId: session.staffId, orderId: null, sold: held, startsAt: now, endsAt,
        });
        membershipIds.push(membershipId);
        await em.update(Charge, { id: charge.id }, { status: 'PAID', paymentId: payment.paymentId, membershipId, updatedAt: () => 'now()' });
        await this.sales.announceRenewed(em, { ...by, clientId: dto.clientId, sold: held, startsAt: now, endsAt }, membershipId, previous);
        await this.sales.announceSettled(em, by, charge.id, payment.paymentId, dto.clientId);
      }
      await this.sales.announcePayment(em, by, payment, dto.clientId);
      return { paymentId: payment.paymentId, receiptNumber: payment.receiptNumber, membershipIds };
    });
  }

  private async takeOver(em: EntityManager, clientId: string): Promise<void> {
    const open = await this.orders.lockOpen(em, clientId);
    if (open) await this.orders.close(em, open.id, 'SOLD_AT_DESK');
  }

  private async priced(session: Session, dto: QuoteDto): Promise<{ figures: Figures; terms: QuotedTerms; planId: string; branchId: string }> {
    const order = dto.orderId ? await this.openOrder(session, dto) : undefined;
    const sale = order ?? { planId: dto.planId!, branchId: dto.branchId! };
    const facts = await this.facts.forSale(session, { clientId: dto.clientId, planId: sale.planId, branchId: sale.branchId, code: dto.code });
    if (order) return { figures: orderFigures(order), terms: order.terms, planId: order.planId, branchId: order.branchId };
    const fig = figures(dto.kind, facts);
    return {
      figures: fig, planId: sale.planId, branchId: sale.branchId,
      terms: { terms: facts.terms, basePrice: fig.basePrice, discountAmount: fig.discountAmount, finalPrice: fig.finalPrice },
    };
  }

  private openOrder(session: Session, dto: QuoteDto): Promise<Order> {
    const beside = (['planId', 'branchId', 'code'] as const).filter((f) => dto[f] !== undefined);
    if (beside.length) throw ApiError.badRequest(beside);
    return this.transaction.run(session.tenantId, async (em) => {
      const order = await em.findOneBy(Order, { id: dto.orderId, clientId: dto.clientId });
      if (!order || orderStatus(order, await this.orders.payments(em, order.id)) !== 'OPEN') {
        throw ApiError.conflict('order-not-open', 'The order is not open; choose the plan again');
      }
      if (order.kind !== dto.kind) throw ApiError.unprocessable('quote-mismatch', 'The order is for another kind of sale');
      return order;
    });
  }

  private async quoted(session: Session, quoteId: string, kind: Quote['kind'], amount: number | undefined): Promise<Quote> {
    const quote = await this.transaction.run(session.tenantId, (em) => em.findOneBy(Quote, { id: quoteId }));
    if (!quote) throw ApiError.notFound();
    refuseQuote({ ...quote, usedAt: null }, kind, amount);
    return quote;
  }

  private request(session: Session, key: string, route: string, body: unknown): IdempotentRequest {
    return { tenantId: session.tenantId, key, hash: requestHash(route, body) };
  }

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

  private async refuseWhileActive(em: EntityManager, tenantId: string, clientId: string): Promise<void> {
    const active = await this.records.lockActive(em, tenantId, clientId);
    if (active) {
      throw ApiError.conflict('membership-still-active', 'A renewal is paid once the current membership is over', {
        endsAt: active.endsAt.toISOString(),
      });
    }
  }
}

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
  if (amount !== undefined && toCents(amount) !== toCents(quote.total)) {
    throw ApiError.unprocessable('amount-mismatch', 'The amount is not the quote\'s total');
  }
}
