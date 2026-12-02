/**
 * Money in whole cents, never floating (FR-007, spec Edge Cases). Amounts enter
 * as the strings PostgreSQL returns for numeric(12,2) or as JSON numbers from
 * another contract, and leave as numbers with two decimals.
 */
export type Cents = number;

export function toCents(value: string | number): Cents {
  const text = typeof value === 'number' ? value.toFixed(2) : value.trim();
  const m = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(text);
  if (!m) throw new Error('not a money amount');
  const cents = Number(m[2]) * 100 + Number((m[3] ?? '').padEnd(2, '0'));
  return m[1] ? -cents : cents;
}

export const fromCents = (cents: Cents): number => Math.round(cents) / 100;

/** The value as PostgreSQL numeric text, e.g. `96000.00`. */
export const sqlMoney = (cents: Cents): string => (cents / 100).toFixed(2);

export interface Promotion {
  readonly discountType: 'PERCENTAGE' | 'FIXED';
  readonly discountValue: number;
}

export interface Price {
  readonly baseCents: Cents;
  readonly discountCents: Cents;
  readonly finalCents: Cents;
}

/**
 * Base price less the promotion's discount: a percentage rounded half up to
 * the cent, or a fixed amount. Never below zero - Catalog guarantees a fixed
 * discount never exceeds the price (007 FR-010), and this clamps regardless.
 */
export function price(basePrice: number, promotion: Promotion | null): Price {
  const baseCents = toCents(basePrice);
  let discountCents = 0;
  if (promotion?.discountType === 'PERCENTAGE') {
    // Percentages carry two decimals: work in hundredths of a percent, as integers.
    const bp = toCents(promotion.discountValue); // basis points x 1 (20.00% -> 2000)
    discountCents = Math.floor((baseCents * bp + 5000) / 10000);
  } else if (promotion?.discountType === 'FIXED') {
    discountCents = toCents(promotion.discountValue);
  }
  discountCents = Math.min(discountCents, baseCents);
  return { baseCents, discountCents, finalCents: baseCents - discountCents };
}
