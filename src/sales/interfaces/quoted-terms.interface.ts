import type { PurchasableTerms } from '../../clients/interfaces/purchasable-terms.interface';

/** A quote's `terms`: Catalog's answer, promotion included, and the prices computed from it - what the sale copies. */
export interface QuotedTerms {
  readonly terms: PurchasableTerms;
  readonly basePrice: number;
  readonly discountAmount: number;
  readonly finalPrice: number;
}
