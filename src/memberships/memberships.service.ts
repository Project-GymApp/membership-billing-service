import { Injectable } from '@nestjs/common';
import { In, IsNull, Not, type EntityManager } from 'typeorm';
import { OrganizationClient } from '../clients/organization.client';
import { decodeCursor, encodeCursor } from '../common/concurrency';
import { ApiError } from '../common/errors/api-error';
import type { Session } from '../common/interfaces/session.interface';
import { TenantTransaction } from '../database/tenant-transaction.service';
import { OutboxService } from '../messaging/outbox.service';
import type { EndMembershipDto } from './dto/end-membership.dto';
import type { EndingQueryDto } from './dto/ending-query.dto';
import type { SetBranchesDto } from './dto/set-branches.dto';
import { Enrollment } from './entities/enrollment.entity';
import { ExpirySchedule } from './entities/expiry-schedule.entity';
import { MembershipBranch } from './entities/membership-branch.entity';
import { Membership } from './entities/membership.entity';
import type { MembershipView } from './interfaces/membership-view.interface';
import { MembershipRecords } from './membership-records.service';
import { membershipView } from './memberships.mapper';

const notActive = () => ApiError.conflict('membership-not-active', 'Only an active membership can change');

/**
 * Memberships as staff see and manage them. Every value shown is the
 * membership's own record; Catalog is never asked. Only an ACTIVE membership
 * can change, and only its authorized branches and whether it has ended.
 */
@Injectable()
export class MembershipsService {
  constructor(
    private readonly organization: OrganizationClient,
    private readonly records: MembershipRecords,
    private readonly outbox: OutboxService,
    private readonly transaction: TenantTransaction,
  ) {}

  /** The client's enrollment, active membership and full history, newest first. */
  forClient(s: Pick<Session, 'tenantId'>, clientId: string) {
    return this.transaction.run(s.tenantId, async (em) => {
      const e = await em.findOne(Enrollment, {
        select: { id: true, branchId: true, enrollmentFee: true, currency: true, enrolledAt: true },
        where: { clientId },
      });
      const rows = await em.find(Membership, { where: { clientId }, order: { startsAt: 'DESC', createdAt: 'DESC' } });
      const branches = await this.records.authorizedBranches(em, rows.map((r) => r.id));
      const items = rows.map((r) => membershipView(r, branches.get(r.id)!));
      return {
        enrollment: e ? { enrollmentId: e.id, branchId: e.branchId, enrollmentFee: e.enrollmentFee, currency: e.currency, enrolledAt: e.enrolledAt.toISOString() } : null,
        active: items.find(isActiveNow) ?? null,
        items,
      };
    });
  }

  get(s: Session, id: string): Promise<MembershipView> {
    return this.transaction.run(s.tenantId, async (em) => this.view(em, await find(em, id)));
  }

  /** Active memberships ending in [from, to), optionally authorizing a branch. */
  ending(s: Session, q: EndingQueryDto) {
    const limit = q.limit ?? 50;
    const after = decodeCursor(q.cursor);
    return this.transaction.run(s.tenantId, async (em) => {
      const query = em
        .createQueryBuilder(Membership, 'm')
        .where('m.status = :status', { status: 'ACTIVE' })
        .andWhere('m.endsAt >= :from AND m.endsAt < :to', { from: new Date(q.endingFrom), to: new Date(q.endingTo) });
      if (q.branchId) {
        query.andWhere('EXISTS (SELECT 1 FROM membership_branches b WHERE b.membership_id = m.id AND b.branch_id = :branchId AND b.active)', {
          branchId: q.branchId,
        });
      }
      if (after) query.andWhere('(m.endsAt, m.id) > (:afterAt, CAST(:afterId AS uuid))', { afterAt: new Date(after[0]), afterId: after[1] });
      const rows = await query.orderBy('m.endsAt').addOrderBy('m.id').limit(limit + 1).getMany();
      const page = rows.slice(0, limit);
      const branches = await this.records.authorizedBranches(em, page.map((r) => r.id));
      const last = page[page.length - 1];
      return {
        items: page.map((r) => membershipView(r, branches.get(r.id)!)),
        nextCursor: rows.length > limit && last ? encodeCursor(last.endsAt.toISOString(), last.id) : null,
      };
    });
  }

  /** Any non-empty set of the gym's branches; new ones confirmed with Organization first. */
  async setBranches(s: Session, id: string, version: number, dto: SetBranchesDto): Promise<MembershipView> {
    const current = await this.get(s, id);
    if (current.version !== version) throw ApiError.preconditionFailed();
    if (current.status !== 'ACTIVE') throw notActive();
    const adding = dto.branchIds.filter((b) => !current.authorizedBranchIds.includes(b));
    // Before the transaction, so no connection is held across a peer call; a branch since closed may stay or go, but not be added.
    for (const b of adding) await this.organization.activeBranch(b, s.token);

    return this.transaction.run(s.tenantId, async (em) => {
      const row = await find(em, id, true);
      if (row.version !== version) throw ApiError.preconditionFailed();
      if (row.status !== 'ACTIVE') throw notActive();
      const ids = dto.branchIds;
      await em.update(MembershipBranch, { membershipId: id, active: true, branchId: Not(In(ids)) }, { active: false, updatedAt: () => 'now()' });
      await em.update(MembershipBranch, { membershipId: id, active: false, branchId: In(ids) }, { active: true, updatedAt: () => 'now()' });
      await em
        .createQueryBuilder()
        .insert()
        .into(MembershipBranch)
        .values(ids.map((branchId) => ({ tenantId: s.tenantId, membershipId: id, branchId })))
        .orIgnore()
        .execute();
      await em.update(Membership, { id }, {
        branchesChangedAt: () => 'now()', branchesChangedByStaffId: s.staffId, version: () => 'version + 1', updatedAt: () => 'now()',
      });
      return this.view(em, await find(em, id));
    });
  }

  /** Ends an active membership now; price, charges and payment untouched; announced. */
  end(s: Session, id: string, version: number, dto: EndMembershipDto): Promise<MembershipView> {
    return this.transaction.run(s.tenantId, async (em) => {
      const row = await find(em, id, true);
      if (row.version !== version) throw ApiError.preconditionFailed();
      if (row.status !== 'ACTIVE') throw notActive();
      await em.update(Membership, { id }, {
        status: 'ENDED', endedAt: () => 'now()', endedByStaffId: s.staffId, endReason: dto.reason || null,
        version: () => 'version + 1', updatedAt: () => 'now()',
      });
      await em.update(ExpirySchedule, { membershipId: id, doneAt: IsNull() }, { doneAt: () => 'now()' });
      await this.outbox.announce(em, {
        tenantId: s.tenantId,
        eventType: 'billing.membership.ended',
        actorStaffId: s.staffId,
        payload: { membershipId: id, clientId: row.clientId, reason: dto.reason || null },
      });
      return this.view(em, await find(em, id));
    });
  }

  private async view(em: EntityManager, row: Membership): Promise<MembershipView> {
    return membershipView(row, (await this.records.authorizedBranches(em, [row.id])).get(row.id)!);
  }
}

/** ACTIVE and not yet past its end: the sweeper may not have reached it. */
const isActiveNow = (m: MembershipView) => m.status === 'ACTIVE' && Date.parse(m.endsAt) > Date.now();

async function find(em: EntityManager, id: string, lock = false): Promise<Membership> {
  const row = await em.findOne(Membership, { where: { id }, ...(lock && { lock: { mode: 'pessimistic_write' as const } }) });
  if (!row) throw ApiError.notFound();
  return row;
}
