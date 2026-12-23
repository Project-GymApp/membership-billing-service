import type { Membership } from './entities/membership.entity';
import type { MembershipView } from './interfaces/membership-view.interface';

export function membershipView(m: Membership, branchIds: string[]): MembershipView {
  return {
    membershipId: m.id,
    clientId: m.clientId,
    origin: m.origin,
    previousMembershipId: m.previousMembershipId,
    soldAtBranchId: m.soldAtBranchId,
    soldByStaffId: m.createdByStaffId,
    online: m.orderId !== null,
    plan: {
      planId: m.planId,
      name: m.planName,
      description: m.planDescription,
      durationValue: m.durationValue,
      durationUnit: m.durationUnit,
      basePrice: m.basePrice,
    },
    promotion: m.promotionId
      ? { promotionId: m.promotionId, name: m.promotionName, code: m.promotionCode, discountType: m.discountType, discountValue: Number(m.discountValue) }
      : null,
    discountAmount: m.discountAmount,
    finalPrice: m.finalPrice,
    currency: m.currency,
    startsAt: m.startsAt.toISOString(),
    endsAt: m.endsAt.toISOString(),
    status: m.status,
    endedAt: m.endedAt?.toISOString() ?? null,
    endReason: m.endReason,
    authorizedBranchIds: branchIds,
    version: m.version,
  };
}
