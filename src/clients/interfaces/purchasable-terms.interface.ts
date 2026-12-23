export interface PurchasableTerms {
  readonly planId: string;
  readonly name: string;
  readonly description: string | null;
  readonly durationValue: number;
  readonly durationUnit: 'DAY' | 'WEEK' | 'MONTH' | 'YEAR';
  readonly basePrice: number;
  readonly offeredBranchIds: string[];
  readonly includedActivityIds?: string[];
  readonly shownOnPage?: boolean;
  readonly promotion: null | {
    readonly promotionId: string;
    readonly name: string;
    readonly code: string;
    readonly requirement: string | null;
    readonly discountType: 'PERCENTAGE' | 'FIXED';
    readonly discountValue: number;
  };
}
