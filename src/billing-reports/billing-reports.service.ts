import { Injectable } from '@nestjs/common';
import { In, Raw } from 'typeorm';
import { isOverdue } from '../charges/charges.mapper';
import { Charge } from '../charges/entities/charge.entity';
import { decodeCursor, encodeCursor } from '../common/concurrency';
import { ApiError } from '../common/errors/api-error';
import { TenantTransaction } from '../database/tenant-transaction.service';
import { Enrollment } from '../memberships/entities/enrollment.entity';
import { MembershipBranch } from '../memberships/entities/membership-branch.entity';
import { Membership } from '../memberships/entities/membership.entity';
import type { ClientIdsDto } from './dto/client-ids.dto';
import type { ExpiringDto } from './dto/expiring.dto';
import type { MovementsDto } from './dto/movements.dto';
import type { OutstandingDto } from './dto/outstanding.dto';
import type { PageDto } from './dto/page.dto';
import type { PeriodDto } from './dto/period.dto';
import type { RevenueDto } from './dto/revenue.dto';

/**
 * The branch where a payment's sale was made: the
 * membership's selling branch, or the enrollment's branch for a fee - this
 * service's own records, so a client moving branch moves no revenue.
 */
const SALE_BRANCH = `(SELECT COALESCE(sm.sold_at_branch_id, se.branch_id)
                        FROM charges sc
                        LEFT JOIN memberships sm ON sm.id = sc.membership_id
                        LEFT JOIN enrollments se ON se.id = sc.enrollment_id
                       WHERE sc.payment_id = p.id ORDER BY sc.created_at, sc.id LIMIT 1)`;

/** Not yet past its end: the sweeper may not have reached it. */
const notEnded = Raw((at) => `${at} > now()`);

const page = <R extends { id: string }>(rows: R[], limit: number, key: (r: R) => string) => {
  const items = rows.slice(0, limit);
  const last = items[items.length - 1];
  return { items, nextCursor: rows.length > limit && last ? encodeCursor(key(last), last.id) : null };
};

/**
 * What Reporting reads, with a service token for audience `billing` and the gym
 * in `X-Virtue-Tenant-Id`. Every value comes from this service's own records.
 */
@Injectable()
export class BillingReportsService {
  constructor(private readonly transaction: TenantTransaction) {}

  /** A client's memberships, newest first. An unknown client, or another gym's, is `active: null, items: []`. */
  clientMemberships(tenantId: string, clientId: string, q: PageDto) {
    const limit = q.limit ?? 50;
    const after = decodeCursor(q.cursor);
    return this.transaction.run(tenantId, async (em) => {
      const query = em.createQueryBuilder(Membership, 'm').where('m.clientId = :clientId', { clientId });
      if (after) query.andWhere('(m.startsAt, m.id) < (:afterAt, CAST(:afterId AS uuid))', { afterAt: new Date(after[0]), afterId: after[1] });
      const rows = await query.orderBy('m.startsAt', 'DESC').addOrderBy('m.id', 'DESC').limit(limit + 1).getMany();
      const a = await em.findOne(Membership, { where: { clientId, status: 'ACTIVE', endsAt: notEnded } });
      const branches = a
        ? await em.find(MembershipBranch, { select: { branchId: true }, where: { membershipId: a.id, active: true }, order: { branchId: 'ASC' } })
        : [];
      const p = page(rows, limit, (r) => r.startsAt.toISOString());
      return {
        active: a
          ? { membershipId: a.id, planName: a.planName, startsAt: a.startsAt.toISOString(), endsAt: a.endsAt.toISOString(),
              finalPrice: a.finalPrice, currency: a.currency, authorizedBranchIds: branches.map((b) => b.branchId) }
          : null,
        items: p.items.map((r) => ({ membershipId: r.id, planName: r.planName, startsAt: r.startsAt.toISOString(), endsAt: r.endsAt.toISOString(),
          status: r.status, finalPrice: r.finalPrice, currency: r.currency, origin: r.origin })),
        nextCursor: p.nextCursor,
      };
    });
  }

  /** Active memberships ending in [from, to), optionally authorizing a branch. */
  expiring(tenantId: string, q: ExpiringDto) {
    const limit = q.limit ?? 50;
    const after = decodeCursor(q.cursor);
    return this.transaction.run(tenantId, async (em) => {
      const query = em
        .createQueryBuilder(Membership, 'm')
        .select(['m.id', 'm.clientId', 'm.endsAt'])
        .where('m.status = :status', { status: 'ACTIVE' })
        .andWhere('m.endsAt >= :from AND m.endsAt < :to', { from: new Date(q.from), to: new Date(q.to) });
      if (q.branchId) {
        query.andWhere('EXISTS (SELECT 1 FROM membership_branches b WHERE b.membership_id = m.id AND b.branch_id = :branchId AND b.active)', {
          branchId: q.branchId,
        });
      }
      if (after) query.andWhere('(m.endsAt, m.id) > (:afterAt, CAST(:afterId AS uuid))', { afterAt: new Date(after[0]), afterId: after[1] });
      const rows = await query.orderBy('m.endsAt').addOrderBy('m.id').limit(limit + 1).getMany();
      const p = page(rows, limit, (r) => r.endsAt.toISOString());
      return { items: p.items.map((r) => ({ membershipId: r.id, clientId: r.clientId, endsAt: r.endsAt.toISOString() })), nextCursor: p.nextCursor };
    });
  }

  /** Payments in [from, to). */
  payments(tenantId: string, q: PeriodDto) {
    const limit = q.limit ?? 50;
    const after = decodeCursor(q.cursor);
    return this.transaction.run(tenantId, async (em) => {
      // Raw: the branch of sale is derived per payment and filtered on, which the query builder cannot express over the subquery.
      const rows = await em.query<{ id: string; client_id: string; amount: string; currency: string; paid_at: Date; method: string; branch_id: string | null; staff: string; receipt_number: number }[]>(
        `SELECT * FROM (
           SELECT p.id, p.client_id, p.amount, p.currency, p.paid_at, m.name AS method, ${SALE_BRANCH} AS branch_id,
                  p.received_by_staff_id AS staff, p.receipt_number
             FROM payments p JOIN payment_methods m ON m.id = p.payment_method_id
            WHERE p.paid_at >= $1 AND p.paid_at < $2 AND ($3::timestamptz IS NULL OR (p.paid_at, p.id) > ($3, $4::uuid))) x
          WHERE ($6::uuid IS NULL OR x.branch_id = $6)
          ORDER BY x.paid_at, x.id LIMIT $5`,
        [new Date(q.from), new Date(q.to), after ? new Date(after[0]) : null, after?.[1] ?? null, limit + 1, q.branchId ?? null],
      );
      const p = page(rows, limit, (r) => r.paid_at.toISOString());
      return {
        items: p.items.map((r) => ({ paymentId: r.id, clientId: r.client_id, amount: Number(r.amount), currency: r.currency,
          paidAt: r.paid_at.toISOString(), paymentMethodName: r.method, branchId: r.branch_id, receivedByStaffId: r.staff,
          receiptNumber: r.receipt_number })),
        nextCursor: p.nextCursor,
      };
    });
  }

  /** Outstanding charges: only renewals are ever pending; voided never appear. */
  outstanding(tenantId: string, q: OutstandingDto) {
    const limit = q.limit ?? 50;
    const after = decodeCursor(q.cursor);
    return this.transaction.run(tenantId, async (em) => {
      const query = em.createQueryBuilder(Charge, 'c').where('c.status = :status', { status: 'PENDING' });
      if (q.overdueOnly) query.andWhere('c.dueAt IS NOT NULL AND c.dueAt < now()');
      if (after) query.andWhere('(c.createdAt, c.id) > (:afterAt, CAST(:afterId AS uuid))', { afterAt: new Date(after[0]), afterId: after[1] });
      const rows = await query.orderBy('c.createdAt').addOrderBy('c.id').limit(limit + 1).getMany();
      const p = page(rows, limit, (r) => r.createdAt.toISOString());
      return {
        items: p.items.map((r) => ({ chargeId: r.id, clientId: r.clientId, amount: r.amount, currency: r.currency,
          dueAt: r.dueAt?.toISOString() ?? null, overdue: isOverdue(r), origin: r.origin })),
        nextCursor: p.nextCursor,
      };
    });
  }

  /**
   * Revenue in [from, to), by method, by branch of sale, or not at all.
   * Two currencies are never added: refused, or - with `perCurrency` - kept apart.
   */
  revenue(tenantId: string, q: RevenueDto) {
    return this.transaction.run(tenantId, async (em) => {
      // Raw: a sum grouped by currency and by method or branch of sale, the latter derived per payment.
      const rows = await em.query<{ currency: string; key: string | null; total: string }[]>(
        `SELECT x.currency, x.key, sum(x.amount)::numeric(14,2)::text AS total FROM (
           SELECT p.currency, p.amount, ${SALE_BRANCH} AS branch_id,
                  CASE $3::text WHEN 'method' THEN m.name WHEN 'branch' THEN (${SALE_BRANCH})::text ELSE NULL END AS key
             FROM payments p JOIN payment_methods m ON m.id = p.payment_method_id
            WHERE p.paid_at >= $1 AND p.paid_at < $2) x
          WHERE ($4::uuid IS NULL OR x.branch_id = $4)
          GROUP BY x.currency, x.key ORDER BY x.key NULLS LAST, x.currency`,
        [new Date(q.from), new Date(q.to), q.groupBy ?? 'none', q.branchId ?? null],
      );
      const cents = (t: string) => Math.round(Number(t) * 100);
      const totals = new Map<string, number>();
      for (const r of rows) totals.set(r.currency, (totals.get(r.currency) ?? 0) + cents(r.total));
      const grouped = q.groupBy === 'method' || q.groupBy === 'branch';
      if (q.perCurrency) {
        return {
          totals: [...totals.entries()].sort().map(([currency, c]) => ({ currency, total: c / 100 })),
          groups: grouped ? rows.map((r) => ({ key: r.key, currency: r.currency, total: Number(r.total) })) : [],
        };
      }
      if (totals.size > 1) throw ApiError.conflict('mixed-currency', 'Payments in this period are in more than one currency');
      return {
        currency: rows[0]?.currency ?? null,
        total: [...totals.values()].reduce((a, b) => a + b, 0) / 100,
        groups: grouped ? rows.map((r) => ({ key: r.key, total: Number(r.total) })) : [],
      };
    });
  }

  /** Enrollments in [from, to), optionally at a branch. */
  enrollments(tenantId: string, q: PeriodDto) {
    const limit = q.limit ?? 50;
    const after = decodeCursor(q.cursor);
    return this.transaction.run(tenantId, async (em) => {
      const query = em
        .createQueryBuilder(Enrollment, 'e')
        .where('e.enrolledAt >= :from AND e.enrolledAt < :to', { from: new Date(q.from), to: new Date(q.to) });
      if (q.branchId) query.andWhere('e.branchId = :branchId', { branchId: q.branchId });
      const count = await query.getCount();
      if (after) query.andWhere('(e.enrolledAt, e.id) > (:afterAt, CAST(:afterId AS uuid))', { afterAt: new Date(after[0]), afterId: after[1] });
      const rows = await query.orderBy('e.enrolledAt').addOrderBy('e.id').limit(limit + 1).getMany();
      const p = page(rows, limit, (r) => r.enrolledAt.toISOString());
      return {
        count,
        items: p.items.map((r) => ({ enrollmentId: r.id, clientId: r.clientId, branchId: r.branchId, enrolledAt: r.enrolledAt.toISOString() })),
        nextCursor: p.nextCursor,
      };
    });
  }

  /** Memberships started (by origin), ended and expired in [from, to), by plan; `branchId` is the selling branch. */
  movements(tenantId: string, q: MovementsDto) {
    return this.transaction.run(tenantId, async (em) => {
      // Raw: conditional counts per plan, each over its own period column.
      const rows = await em.query<{ plan_name: string; enrollments: number; renewals: number; ended: number; expired: number }[]>(
        `SELECT plan_name,
                count(*) FILTER (WHERE starts_at >= $1 AND starts_at < $2 AND origin = 'ENROLLMENT')::int AS enrollments,
                count(*) FILTER (WHERE starts_at >= $1 AND starts_at < $2 AND origin = 'RENEWAL')::int AS renewals,
                count(*) FILTER (WHERE status = 'ENDED' AND ended_at >= $1 AND ended_at < $2)::int AS ended,
                count(*) FILTER (WHERE status = 'EXPIRED' AND ends_at >= $1 AND ends_at < $2)::int AS expired
           FROM memberships
          WHERE ($3::uuid IS NULL OR sold_at_branch_id = $3)
          GROUP BY plan_name
         HAVING count(*) FILTER (WHERE (starts_at >= $1 AND starts_at < $2) OR (status = 'ENDED' AND ended_at >= $1 AND ended_at < $2)
                                    OR (status = 'EXPIRED' AND ends_at >= $1 AND ends_at < $2)) > 0
          ORDER BY plan_name`,
        [new Date(q.from), new Date(q.to), q.branchId ?? null],
      );
      return { groups: rows.map((r) => ({ planName: r.plan_name, enrollments: r.enrollments, renewals: r.renewals, ended: r.ended, expired: r.expired })) };
    });
  }

  /** The active membership of each of up to 500 clients; those without one are absent. */
  activeMemberships(tenantId: string, q: ClientIdsDto) {
    return this.transaction.run(tenantId, async (em) => {
      const rows = await em.find(Membership, {
        select: { clientId: true, id: true, planName: true, endsAt: true },
        where: { clientId: In(q.clientIds), status: 'ACTIVE', endsAt: notEnded },
      });
      return { items: rows.map((r) => ({ clientId: r.clientId, membershipId: r.id, planName: r.planName, endsAt: r.endsAt.toISOString() })) };
    });
  }
}
