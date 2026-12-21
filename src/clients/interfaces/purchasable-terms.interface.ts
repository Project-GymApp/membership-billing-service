/** Catalog's sale terms, copied into the sale and never read again. */
export interface PurchasableTerms {
  readonly planId: string;
  readonly name: string;
  readonly description: string | null;
  readonly durationValue: number;
  readonly durationUnit: 'DAY' | 'WEEK' | 'MONTH' | 'YEAR';
  readonly basePrice: number;
  readonly offeredBranchIds: string[];
  /** Absent only on terms held before 014 (an open quote or pending charge). */
  readonly includedActivityIds?: string[];
  readonly promotion: null | {
    readonly promotionId: string;
    readonly name: string;
    readonly code: string;
    readonly requirement: string | null;
    readonly discountType: 'PERCENTAGE' | 'FIXED';
    readonly discountValue: number;
  };
}
