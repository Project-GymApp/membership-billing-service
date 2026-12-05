/** A membership as staff see it: its own record, never Catalog's current terms. */
export interface MembershipView {
  readonly membershipId: string;
  readonly clientId: string;
  readonly origin: 'ENROLLMENT' | 'RENEWAL';
  readonly previousMembershipId: string | null;
  readonly soldAtBranchId: string;
  readonly soldByStaffId: string;
  readonly plan: {
    readonly planId: string;
    readonly name: string;
    readonly description: string | null;
    readonly durationValue: number;
    readonly durationUnit: string;
    readonly basePrice: number;
  };
  readonly promotion: {
    readonly promotionId: string;
    readonly name: string | null;
    readonly code: string | null;
    readonly discountType: string | null;
    readonly discountValue: number;
  } | null;
  readonly discountAmount: number;
  readonly finalPrice: number;
  readonly currency: string;
  readonly startsAt: string;
  readonly endsAt: string;
  readonly status: 'ACTIVE' | 'EXPIRED' | 'ENDED';
  readonly endedAt: string | null;
  readonly endReason: string | null;
  readonly authorizedBranchIds: string[];
  readonly version: number;
}
