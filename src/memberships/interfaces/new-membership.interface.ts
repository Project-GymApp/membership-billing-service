import type { PurchasableTerms } from '../../clients/interfaces/purchasable-terms.interface';

export interface SoldTerms {
  readonly terms: PurchasableTerms;
  readonly branchId: string;
  readonly discountCents: number;
  readonly finalCents: number;
  readonly currency: string;
}

export interface NewMembership {
  readonly tenantId: string;
  readonly clientId: string;
  readonly origin: 'ENROLLMENT' | 'RENEWAL';
  readonly enrollmentId: string | null;
  readonly previousMembershipId: string | null;
  readonly staffId: string | null;
  readonly orderId: string | null;
  readonly sold: SoldTerms;
  readonly startsAt: Date;
  readonly endsAt: Date;
}
