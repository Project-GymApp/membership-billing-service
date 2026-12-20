import { Injectable } from '@nestjs/common';
import { TenantTransaction } from '../database/tenant-transaction.service';
import { MembershipBranch } from '../memberships/entities/membership-branch.entity';
import { MembershipIncludedActivity } from '../memberships/entities/membership-included-activity.entity';
import { Membership } from '../memberships/entities/membership.entity';
import type { Eligibility } from './interfaces/eligibility.interface';

const NONE: Eligibility = { active: false, membershipId: null, endDate: null, authorizedBranchIds: [], includedActivityIds: [] };

/**
 * C33 for Scheduling: the client's active membership - its own authorized
 * branches and included activities, never Catalog's current ones. No active
 * membership, or a client unknown to this gym, is `active: false`, not 404.
 */
@Injectable()
export class EligibilityService {
  constructor(private readonly transaction: TenantTransaction) {}

  forClient(tenantId: string, clientId: string): Promise<Eligibility> {
    return this.transaction.run(tenantId, async (em) => {
      const m = await em
        .createQueryBuilder(Membership, 'm')
        .where("m.clientId = :clientId AND m.status = 'ACTIVE' AND m.endsAt > now()", { clientId })
        .getOne();
      if (!m) return NONE;
      const [branches, activities] = await Promise.all([
        em.find(MembershipBranch, { where: { membershipId: m.id, active: true }, order: { branchId: 'ASC' } }),
        em.find(MembershipIncludedActivity, { where: { membershipId: m.id }, order: { activityId: 'ASC' } }),
      ]);
      return {
        active: true,
        membershipId: m.id,
        endDate: m.endsAt.toISOString(),
        authorizedBranchIds: branches.map((b) => b.branchId),
        includedActivityIds: activities.map((a) => a.activityId),
      };
    });
  }
}
