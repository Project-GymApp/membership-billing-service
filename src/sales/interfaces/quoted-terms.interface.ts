import type { PurchasableTerms } from '../../clients/interfaces/purchasable-terms.interface';

export interface QuotedTerms {
  readonly terms: PurchasableTerms;
  readonly basePrice: number;
  readonly discountAmount: number;
  readonly finalPrice: number;
}
