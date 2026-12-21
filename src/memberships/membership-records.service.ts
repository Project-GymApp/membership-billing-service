import { randomUUID } from 'node:crypto';
import { In, IsNull, type EntityManager } from 'typeorm';
import { Injectable } from '@nestjs/common';
import { OutboxService } from '../messaging/outbox.service';
import { fromCents } from '../pricing/pricing';
import { ExpirySchedule } from './entities/expiry-schedule.entity';
import { MembershipBranch } from './entities/membership-branch.entity';
import { MembershipIncludedActivity } from './entities/membership-included-activity.entity';
import { Membership } from './entities/membership.entity';
import type { NewMembership } from './interfaces/new-membership.interface';

/**
 * Writing and reading memberships inside a caller's transaction. Shared by
 * enrollment, renewal, the expiry sweeper and the staff reads.
 */
@Injectable()
export class MembershipRecords {
  constructor(private readonly outbox: OutboxService) {}

  async insertMembership(em: EntityManager, m: NewMembership): Promise<string> {
    const id = randomUUID();
    const t = m.sold.terms;
    const p = t.promotion;
    await em.insert(Membership, {
      id, tenantId: m.tenantId, clientId: m.clientId, origin: m.origin, enrollmentId: m.enrollmentId,
      previousMembershipId: m.previousMembershipId, soldAtBranchId: m.sold.branchId, createdByStaffId: m.staffId,
      planId: t.planId, planName: t.name, planDescription: t.description ?? null, durationValue: t.durationValue,
      durationUnit: t.durationUnit, basePrice: t.basePrice,
      promotionId: p?.promotionId ?? null, promotionName: p?.name ?? null, promotionCode: p?.code ?? null,
      discountType: p?.discountType ?? null, discountValue: p?.discountValue ?? null,
      discountAmount: fromCents(m.sold.discountCents), finalPrice: fromCents(m.sold.finalCents),
      currency: m.sold.currency, startsAt: m.startsAt, endsAt: m.endsAt,
    });
    // Authorized branches start as those the plan was offered at.
    const branchIds = [...new Set(t.offeredBranchIds)];
    if (branchIds.length) {
      await em.insert(MembershipBranch, branchIds.map((branchId) => ({ tenantId: m.tenantId, membershipId: id, branchId })));
    }
    // The activities the plan includes in this sale's terms, frozen: a later plan change never reaches them (014 FR-032).
    const activityIds = [...new Set(t.includedActivityIds ?? [])];
    if (activityIds.length) {
      await em.insert(MembershipIncludedActivity, activityIds.map((activityId) => ({ tenantId: m.tenantId, membershipId: id, activityId })));
    }
    await em.insert(ExpirySchedule, { membershipId: id, tenantId: m.tenantId, dueAt: m.endsAt });
    return id;
  }

  /**
   * Expires the membership if it is still ACTIVE and its end has passed: status,
   * schedule row and a SYSTEM announcement in the caller's transaction. True when
   * it expired it; a second caller finds it no longer ACTIVE and does nothing.
   */
  async expireIfDue(em: EntityManager, tenantId: string, membershipId: string, now = new Date()): Promise<boolean> {
    const { raw } = await em
      .createQueryBuilder()
      .update(Membership)
      .set({ status: 'EXPIRED', version: () => 'version + 1', updatedAt: () => 'now()' })
      .where('id = :membershipId AND status = :active AND ends_at <= :now', { membershipId, active: 'ACTIVE', now })
      .returning('client_id, ends_at')
      .execute();
    const expired = (raw as { client_id: string; ends_at: Date }[])[0];
    if (!expired) return false;
    await em.update(ExpirySchedule, { membershipId, doneAt: IsNull() }, { doneAt: () => 'now()' });
    await this.outbox.announce(em, {
      tenantId,
      eventType: 'billing.membership.expired',
      actorStaffId: null,
      occurredAt: expired.ends_at,
      payload: { membershipId, clientId: expired.client_id },
    });
    return true;
  }

  /**
   * The client's active membership, locked; one already past its end is expired
   * here first, so it does not block a sale for up to a sweep.
   */
  async lockActive(em: EntityManager, tenantId: string, clientId: string): Promise<Membership | undefined> {
    const active = await em.findOne(Membership, { where: { clientId, status: 'ACTIVE' }, lock: { mode: 'pessimistic_write' } });
    if (!active || (await this.expireIfDue(em, tenantId, active.id))) return undefined;
    return active;
  }

  /** The client's most recent membership, the one a renewal follows. */
  async latestMembershipId(em: EntityManager, clientId: string): Promise<string | null> {
    const latest = await em.findOne(Membership, {
      select: { id: true },
      where: { clientId },
      order: { startsAt: 'DESC', createdAt: 'DESC' },
    });
    return latest?.id ?? null;
  }

  async authorizedBranches(em: EntityManager, membershipIds: string[]): Promise<Map<string, string[]>> {
    const out = new Map<string, string[]>(membershipIds.map((id) => [id, []]));
    if (!membershipIds.length) return out;
    const rows = await em.find(MembershipBranch, {
      select: { membershipId: true, branchId: true },
      where: { membershipId: In(membershipIds), active: true },
      order: { branchId: 'ASC' },
    });
    for (const r of rows) out.get(r.membershipId)!.push(r.branchId);
    return out;
  }
}
