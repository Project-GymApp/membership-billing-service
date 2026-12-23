import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { Charge } from '../charges/entities/charge.entity';
import { Payment } from '../charges/entities/payment.entity';
import { ApiError } from '../common/errors/api-error';
import { Enrollment } from '../memberships/entities/enrollment.entity';
import type { SoldTerms } from '../memberships/interfaces/new-membership.interface';
import { MembershipRecords } from '../memberships/membership-records.service';
import type { BillingEvent } from '../messaging/interfaces/billing-event.interface';
import { OutboxService } from '../messaging/outbox.service';
import { PaymentMethod } from '../payment-methods/entities/payment-method.entity';
import { fromCents } from '../pricing/pricing';
import type { PaidSale } from './interfaces/paid-sale.interface';
import type { PaymentRecord } from './interfaces/payment-record.interface';
import type { SaleMaker } from './interfaces/sale-maker.interface';

type Origin = 'ENROLLMENT_FEE' | 'MEMBERSHIP' | 'RENEWAL';

@Injectable()
export class SaleRecords {
  constructor(
    private readonly memberships: MembershipRecords,
    private readonly outbox: OutboxService,
  ) {}

  async enroll(em: EntityManager, s: PaidSale, enrollmentId: string, feeCents: number) {
    const { tenantId, clientId, branchId, sold, startsAt, endsAt } = s;
    const by = author(s.maker);
    await em.insert(Enrollment, {
      id: enrollmentId, tenantId, clientId, branchId, enrollmentFee: fromCents(feeCents), currency: sold.currency,
      enrolledAt: startsAt, createdByStaffId: by.staffId, orderId: by.orderId, notes: s.notes ?? null,
    });
    const membershipId = await this.memberships.insertMembership(em, {
      tenantId, clientId, origin: 'ENROLLMENT', enrollmentId, previousMembershipId: null, ...by, sold, startsAt, endsAt,
    });
    const payment = await this.pay(em, s, feeCents + sold.finalCents);
    const charges: Array<{ origin: Origin; cents: number; enrollmentId?: string; membershipId?: string }> = [];
    if (feeCents > 0) charges.push({ origin: 'ENROLLMENT_FEE', cents: feeCents, enrollmentId });
    charges.push({ origin: 'MEMBERSHIP', cents: sold.finalCents, membershipId });

    await this.announce(em, s, 'billing.enrollment.completed', { enrollmentId, clientId, branchId, membershipId });
    await this.announce(em, s, 'billing.membership.created', membershipPayload(membershipId, clientId, sold, startsAt, endsAt));
    for (const c of charges) {
      const chargeId = randomUUID();
      await em.insert(Charge, {
        id: chargeId, tenantId, clientId, origin: c.origin, enrollmentId: c.enrollmentId ?? null, membershipId: c.membershipId ?? null,
        amount: fromCents(c.cents), currency: sold.currency, status: 'PAID', paymentId: payment.paymentId,
        createdByStaffId: by.staffId, orderId: by.orderId,
      });
      await this.announceCharge(em, s, chargeId, clientId, c.cents, c.origin, null);
      await this.announceSettled(em, s, chargeId, payment.paymentId, clientId);
    }
    await this.announcePayment(em, s, payment, clientId);
    return { enrollmentId, membershipId, paymentId: payment.paymentId, receiptNumber: payment.receiptNumber };
  }

  async renew(em: EntityManager, s: PaidSale, chargeId: string) {
    const { tenantId, clientId, sold, startsAt, endsAt } = s;
    const by = author(s.maker);
    const previous = await this.memberships.latestMembershipId(em, clientId);
    const membershipId = await this.memberships.insertMembership(em, {
      tenantId, clientId, origin: 'RENEWAL', enrollmentId: null, previousMembershipId: previous, ...by, sold, startsAt, endsAt,
    });
    const payment = await this.pay(em, s, sold.finalCents);
    await em.insert(Charge, {
      id: chargeId, tenantId, clientId, origin: 'RENEWAL', membershipId, amount: fromCents(sold.finalCents), currency: sold.currency,
      terms: { ...sold, staffId: by.staffId }, status: 'PAID', paymentId: payment.paymentId, createdByStaffId: by.staffId, orderId: by.orderId,
    });
    await this.announce(em, s, 'billing.membership.renewed', {
      ...membershipPayload(membershipId, clientId, sold, startsAt, endsAt), previousMembershipId: previous,
    });
    await this.announceCharge(em, s, chargeId, clientId, sold.finalCents, 'RENEWAL', null);
    await this.announceSettled(em, s, chargeId, payment.paymentId, clientId);
    await this.announcePayment(em, s, payment, clientId);
    return { membershipId, chargeId, paymentId: payment.paymentId, receiptNumber: payment.receiptNumber };
  }

  async pay(
    em: EntityManager,
    p: Pick<PaidSale, 'tenantId' | 'maker' | 'clientId' | 'methodId' | 'paidAt' | 'reference' | 'notes'> & { sold: { currency: string } },
    amountCents: number,
  ): Promise<PaymentRecord> {
    const onlinePaymentId = 'onlinePaymentId' in p.maker ? p.maker.onlinePaymentId : null;
    const method = await em.findOne(PaymentMethod, { select: { name: true, status: true, kind: true }, where: { id: p.methodId } });
    if (method?.status !== 'ACTIVE' || method.kind !== (onlinePaymentId ? 'ONLINE' : 'STAFF')) {
      throw ApiError.unprocessable('payment-method-not-active', 'The payment method does not exist in this gym or is not active');
    }
    const counter = await em.query<{ last_number: number }[]>(
      `INSERT INTO receipt_counters (tenant_id, last_number) VALUES ($1, 1)
       ON CONFLICT (tenant_id) DO UPDATE SET last_number = receipt_counters.last_number + 1 RETURNING last_number`,
      [p.tenantId],
    );
    const paymentId = randomUUID();
    const receiptNumber = counter[0].last_number;
    await em.insert(Payment, {
      id: paymentId, tenantId: p.tenantId, clientId: p.clientId, paymentMethodId: p.methodId, receivedByStaffId: author(p.maker).staffId,
      onlinePaymentId, amount: fromCents(amountCents), currency: p.sold.currency, paidAt: p.paidAt, receiptNumber,
      reference: p.reference ?? null, notes: p.notes ?? null,
    });
    return { paymentId, receiptNumber, amountCents, methodName: method.name };
  }

  async onlineMethod(em: EntityManager, tenantId: string): Promise<string> {
    await em
      .createQueryBuilder()
      .insert()
      .into(PaymentMethod)
      .values({ id: randomUUID(), tenantId, name: 'Pago en línea', nameKey: 'pago en línea', kind: 'ONLINE', displayOrder: 1000 })
      .orIgnore()
      .execute();
    return (await em.findOneOrFail(PaymentMethod, { select: { id: true }, where: { kind: 'ONLINE' } })).id;
  }

  async expireOverdue(em: EntityManager, tenantId: string, clientId: string): Promise<void> {
    await this.memberships.lockActive(em, tenantId, clientId);
  }

  announceRenewed(em: EntityManager, s: Pick<PaidSale, 'tenantId' | 'maker' | 'clientId' | 'sold' | 'startsAt' | 'endsAt'>, membershipId: string, previous: string | null) {
    return this.announce(em, s, 'billing.membership.renewed', {
      ...membershipPayload(membershipId, s.clientId, s.sold, s.startsAt, s.endsAt), previousMembershipId: previous,
    });
  }

  announceCharge(em: EntityManager, s: Pick<PaidSale, 'tenantId' | 'maker'>, chargeId: string, clientId: string, cents: number, origin: Origin, dueAt: Date | null) {
    return this.announce(em, s, 'billing.charge.created', { chargeId, clientId, amount: fromCents(cents), origin, dueAt: dueAt?.toISOString() ?? null });
  }

  announceSettled(em: EntityManager, s: Pick<PaidSale, 'tenantId' | 'maker'>, chargeId: string, paymentId: string, clientId: string) {
    return this.announce(em, s, 'billing.charge.settled', { chargeId, paymentId, clientId });
  }

  announcePayment(em: EntityManager, s: Pick<PaidSale, 'tenantId' | 'maker'>, p: PaymentRecord, clientId: string) {
    return this.announce(em, s, 'billing.payment.registered', {
      paymentId: p.paymentId, clientId, amount: fromCents(p.amountCents), paymentMethodName: p.methodName, receiptNumber: p.receiptNumber,
    });
  }

  private announce(em: EntityManager, s: Pick<PaidSale, 'tenantId' | 'maker'>, eventType: BillingEvent, payload: Record<string, unknown>) {
    const { staffId } = author(s.maker);
    return this.outbox.announce(em, { tenantId: s.tenantId, eventType, actorStaffId: staffId, byClient: staffId === null, payload });
  }
}

function author(maker: SaleMaker): { staffId: string | null; orderId: string | null } {
  return 'staffId' in maker ? { staffId: maker.staffId, orderId: null } : { staffId: null, orderId: maker.orderId };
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
