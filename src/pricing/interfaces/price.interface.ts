/** An amount in whole cents. */
export type Cents = number;

export interface Promotion {
  readonly discountType: 'PERCENTAGE' | 'FIXED';
  readonly discountValue: number;
}

export interface Price {
  readonly baseCents: Cents;
  readonly discountCents: Cents;
  readonly finalCents: Cents;
}
