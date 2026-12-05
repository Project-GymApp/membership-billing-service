import type { PurchasableTerms } from '../../clients/interfaces/purchasable-terms.interface';

/** A sale's figures, as quoted and as the receptionist confirms them. */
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
