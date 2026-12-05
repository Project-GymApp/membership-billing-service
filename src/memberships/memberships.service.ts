import { Injectable } from '@nestjs/common';
import { OrganizationClient } from '../clients/organization.client';
import { decodeCursor, encodeCursor } from '../common/concurrency';
import { ApiError } from '../common/errors/api-error';
import type { Session } from '../common/interfaces/session.interface';
import { type Tx, withTenant } from '../database/db';
import { OutboxService } from '../messaging/outbox.service';
import type { EndMembershipDto } from './dto/end-membership.dto';
import type { EndingQueryDto } from './dto/ending-query.dto';
import type { SetBranchesDto } from './dto/set-branches.dto';
import type { MembershipRow } from './interfaces/membership-row.interface';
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
  ) {}

  /** The client's enrollment, active membership and full history, newest first. */
  forClient(s: Session, clientId: string) {
    return withTenant(s.tenantId, async (tx) => {
      const enrollment = await tx.query<{ id: string; branch_id: string; enrollment_fee: string; currency: string; enrolled_at: Date }>(
        'SELECT id, branch_id, enrollment_fee, currency, enrolled_at FROM enrollments WHERE client_id = $1', [clientId]);
      const { rows } = await tx.query<MembershipRow>(
        'SELECT * FROM memberships WHERE client_id = $1 ORDER BY starts_at DESC, created_at DESC', [clientId]);
      const branches = await this.records.authorizedBranches(tx, rows.map((r) => r.id));
      const items = rows.map((r) => membershipView(r, branches.get(r.id)!));
      const e = enrollment.rows[0];
      return {
        enrollment: e ? { enrollmentId: e.id, branchId: e.branch_id, enrollmentFee: Number(e.enrollment_fee), currency: e.currency, enrolledAt: e.enrolled_at.toISOString() } : null,
        active: items.find(isActiveNow) ?? null,
        items,
      };
    });
  }

  get(s: Session, id: string): Promise<MembershipView> {
    return withTenant(s.tenantId, async (tx) => this.view(tx, await find(tx, id)));
  }

  /** Active memberships ending in [from, to), optionally authorizing a branch. */
  ending(s: Session, q: EndingQueryDto) {
    const limit = q.limit ?? 50;
    const after = decodeCursor(q.cursor);
    return withTenant(s.tenantId, async (tx) => {
      const { rows } = await tx.query<MembershipRow>(
        `SELECT m.* FROM memberships m
          WHERE m.status = 'ACTIVE' AND m.ends_at >= $1 AND m.ends_at < $2
            AND ($3::uuid IS NULL OR EXISTS (SELECT 1 FROM membership_branches b WHERE b.membership_id = m.id AND b.branch_id = $3 AND b.active))
            AND ($4::timestamptz IS NULL OR (m.ends_at, m.id) > ($4, $5::uuid))
          ORDER BY m.ends_at, m.id LIMIT $6`,
        [new Date(q.endingFrom), new Date(q.endingTo), q.branchId ?? null, after ? new Date(after[0]) : null, after?.[1] ?? null, limit + 1],
      );
      const page = rows.slice(0, limit);
      const branches = await this.records.authorizedBranches(tx, page.map((r) => r.id));
      const last = page[page.length - 1];
      return {
        items: page.map((r) => membershipView(r, branches.get(r.id)!)),
        nextCursor: rows.length > limit && last ? encodeCursor(last.ends_at.toISOString(), last.id) : null,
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

    return withTenant(s.tenantId, async (tx) => {
      const row = await find(tx, id, true);
      if (row.version !== version) throw ApiError.preconditionFailed();
      if (row.status !== 'ACTIVE') throw notActive();
      await tx.query('UPDATE membership_branches SET active = false, updated_at = now() WHERE membership_id = $1 AND active AND NOT (branch_id = ANY($2::uuid[]))', [id, dto.branchIds]);
      for (const b of dto.branchIds) {
        await tx.query(
          `INSERT INTO membership_branches (tenant_id, membership_id, branch_id) VALUES ($1, $2, $3)
           ON CONFLICT (membership_id, branch_id) DO UPDATE SET active = true, updated_at = now() WHERE NOT membership_branches.active`,
          [s.tenantId, id, b],
        );
      }
      await tx.query(
        `UPDATE memberships SET branches_changed_at = now(), branches_changed_by_staff_id = $2, version = version + 1, updated_at = now() WHERE id = $1`,
        [id, s.staffId],
      );
      return this.view(tx, await find(tx, id));
    });
  }

  /** Ends an active membership now; price, charges and payment untouched; announced. */
  end(s: Session, id: string, version: number, dto: EndMembershipDto): Promise<MembershipView> {
    return withTenant(s.tenantId, async (tx) => {
      const row = await find(tx, id, true);
      if (row.version !== version) throw ApiError.preconditionFailed();
      if (row.status !== 'ACTIVE') throw notActive();
      await tx.query(
        `UPDATE memberships SET status = 'ENDED', ended_at = now(), ended_by_staff_id = $2, end_reason = $3,
                version = version + 1, updated_at = now() WHERE id = $1`,
        [id, s.staffId, dto.reason || null],
      );
      await tx.query('UPDATE expiry_schedule SET done_at = now() WHERE membership_id = $1 AND done_at IS NULL', [id]);
      await this.outbox.announce(tx, {
        tenantId: s.tenantId,
        eventType: 'billing.membership.ended',
        actorStaffId: s.staffId,
        payload: { membershipId: id, clientId: row.client_id, reason: dto.reason || null },
      });
      return this.view(tx, await find(tx, id));
    });
  }

  private async view(tx: Tx, row: MembershipRow): Promise<MembershipView> {
    return membershipView(row, (await this.records.authorizedBranches(tx, [row.id])).get(row.id)!);
  }
}

/** ACTIVE and not yet past its end: the sweeper may not have reached it. */
const isActiveNow = (m: MembershipView) => m.status === 'ACTIVE' && Date.parse(m.endsAt) > Date.now();

async function find(tx: Tx, id: string, lock = false): Promise<MembershipRow> {
  const { rows } = await tx.query<MembershipRow>(`SELECT * FROM memberships WHERE id = $1${lock ? ' FOR UPDATE' : ''}`, [id]);
  if (!rows[0]) throw ApiError.notFound();
  return rows[0];
}
