import type { PurchasableTerms } from '../../clients/interfaces/purchasable-terms.interface';

export interface Figures {
  basePrice: number;
  discountAmount: number;
  finalPrice: number;
  enrollmentFee: number;
  total: number;
  currency: string;
  promotion: PurchasableTerms['promotion'];
  offeredBranchIds: string[];
}
