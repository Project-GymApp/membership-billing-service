import type { Order } from '../orders/entities/order.entity';
import { fromCents, price, toCents } from '../pricing/pricing';
import type { SoldTerms } from '../memberships/interfaces/new-membership.interface';
import type { Figures } from './interfaces/figures.interface';
import type { QuotedTerms } from './interfaces/quoted-terms.interface';
import type { Facts } from './interfaces/sale-facts.interface';

export function figures(kind: 'ENROLLMENT' | 'RENEWAL', { terms, config }: Facts): Figures {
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

export function orderFigures(order: Order): Figures {
  const { terms, basePrice, discountAmount, finalPrice } = order.terms;
  return {
    basePrice, discountAmount, finalPrice, enrollmentFee: order.enrollmentFee, total: order.total, currency: order.currency,
    promotion: terms.promotion, offeredBranchIds: terms.offeredBranchIds,
  };
}

export function soldFrom({ terms: t, branchId, currency }: { terms: QuotedTerms; branchId: string; currency: string }): SoldTerms {
  return { terms: t.terms, branchId, discountCents: toCents(t.discountAmount), finalCents: toCents(t.finalPrice), currency };
}
