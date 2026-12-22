import type { Cents, Price, Promotion } from './interfaces/price.interface';

export function toCents(value: string | number): Cents {
  const text = typeof value === 'number' ? value.toFixed(2) : value.trim();
  const m = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(text);
  if (!m) throw new Error('not a money amount');
  const cents = Number(m[2]) * 100 + Number((m[3] ?? '').padEnd(2, '0'));
  return m[1] ? -cents : cents;
}

export const fromCents = (cents: Cents): number => Math.round(cents) / 100;

export const sqlMoney = (cents: Cents): string => (cents / 100).toFixed(2);

export function price(basePrice: number, promotion: Promotion | null): Price {
  const baseCents = toCents(basePrice);
  let discountCents = 0;
  if (promotion?.discountType === 'PERCENTAGE') {
    const bp = toCents(promotion.discountValue);
    discountCents = Math.floor((baseCents * bp + 5000) / 10000);
  } else if (promotion?.discountType === 'FIXED') {
    discountCents = toCents(promotion.discountValue);
  }
  discountCents = Math.min(discountCents, baseCents);
  return { baseCents, discountCents, finalCents: baseCents - discountCents };
}
