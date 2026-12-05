import type { MembershipRow } from './interfaces/membership-row.interface';
import type { MembershipView } from './interfaces/membership-view.interface';

export function membershipView(r: MembershipRow, branchIds: string[]): MembershipView {
  return {
    membershipId: r.id,
    clientId: r.client_id,
    origin: r.origin,
    previousMembershipId: r.previous_membership_id,
    soldAtBranchId: r.sold_at_branch_id,
    soldByStaffId: r.created_by_staff_id,
    plan: {
      planId: r.plan_id,
      name: r.plan_name,
      description: r.plan_description,
      durationValue: r.duration_value,
      durationUnit: r.duration_unit,
      basePrice: Number(r.base_price),
    },
    promotion: r.promotion_id
      ? { promotionId: r.promotion_id, name: r.promotion_name, code: r.promotion_code, discountType: r.discount_type, discountValue: Number(r.discount_value) }
      : null,
    discountAmount: Number(r.discount_amount),
    finalPrice: Number(r.final_price),
    currency: r.currency,
    startsAt: r.starts_at.toISOString(),
    endsAt: r.ends_at.toISOString(),
    status: r.status,
    endedAt: r.ended_at?.toISOString() ?? null,
    endReason: r.end_reason,
    authorizedBranchIds: branchIds,
    version: r.version,
  };
}
