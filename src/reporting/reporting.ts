import { Body, Controller, Get, HttpCode, Injectable, Module, Param, ParseUUIDPipe, Post, Query, Req } from '@nestjs/common';
import { Transform, Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsBoolean, IsDateString, IsIn, IsInt, IsOptional, IsString, IsUUID, Matches, Max, Min } from 'class-validator';
import { decodeCursor, encodeCursor } from '../common/concurrency';
import { ApiError } from '../common/errors/api-error';
import { withTenant } from '../database/db';
import { RequiresServiceScope } from '../common/decorators/requires-service-scope.decorator';
import type { ServiceRequest } from '../common/interfaces/service-request.interface';

/**
 * C14-C16 for Reporting (FR-031-FR-034, contracts/reporting.md): a C21 service
 * token for audience `billing` and the gym in `X-Virtue-Tenant-Id`. Every value
 * from this service's own records. Revenue is never grouped by branch (FR-033).
 */
const Page = (): PropertyDecorator => (t, k) => [IsOptional(), Type(() => Number), IsInt(), Min(1), Max(200)].forEach((d) => d(t, k));
const Cursor = (): PropertyDecorator => (t, k) => [IsOptional(), IsString(), Matches(/^[A-Za-z0-9_-]{1,300}$/)].forEach((d) => d(t, k));

export class PageDto {
  @Page() limit?: number;
  @Cursor() cursor?: string;
}

export class ExpiringDto extends PageDto {
  @IsDateString({ strict: true }) from!: string;
  @IsDateString({ strict: true }) to!: string;
  @IsOptional() @IsUUID() branchId?: string;
}

export class PeriodDto extends PageDto {
  @IsDateString({ strict: true }) from!: string;
  @IsDateString({ strict: true }) to!: string;
  /** The branch where the sale was made (009 Clarification Q3). */
  @IsOptional() @IsUUID() branchId?: string;
}

export class MovementsDto {
  @IsDateString({ strict: true }) from!: string;
  @IsDateString({ strict: true }) to!: string;
  @IsOptional() @IsUUID() branchId?: string;
  @IsOptional() @IsIn(['plan']) groupBy?: 'plan';
}

export class ClientIdsDto {
  @IsArray() @ArrayMaxSize(500) @IsUUID('all', { each: true }) clientIds!: string[];
}

export class OutstandingDto extends PageDto {
  @IsOptional() @Transform(({ value }) => (value === 'true' ? true : value === 'false' ? false : value)) @IsBoolean() overdueOnly?: boolean;
}

export class RevenueDto {
  @IsDateString({ strict: true }) from!: string;
  @IsDateString({ strict: true }) to!: string;
  @IsOptional() @IsIn(['method', 'branch', 'none']) groupBy?: 'method' | 'branch' | 'none';
  @IsOptional() @IsUUID() branchId?: string;
  /** Totals and groups per currency, instead of refusing two currencies (009). */
  @IsOptional() @Transform(({ value }) => (value === 'true' ? true : value === 'false' ? false : value)) @IsBoolean() perCurrency?: boolean;
}

/**
 * The branch where a payment's sale was made (009 Clarification Q3): the
 * membership's selling branch, or the enrollment's branch for a fee - this
 * service's own records, so a client moving branch moves no revenue.
 */
const SALE_BRANCH = `(SELECT COALESCE(sm.sold_at_branch_id, se.branch_id)
                        FROM charges sc
                        LEFT JOIN memberships sm ON sm.id = sc.membership_id
                        LEFT JOIN enrollments se ON se.id = sc.enrollment_id
                       WHERE sc.payment_id = p.id ORDER BY sc.created_at, sc.id LIMIT 1)`;

const page = <R extends { id: string }>(rows: R[], limit: number, key: (r: R) => string) => {
  const items = rows.slice(0, limit);
  const last = items[items.length - 1];
  return { items, nextCursor: rows.length > limit && last ? encodeCursor(key(last), last.id) : null };
};

@Injectable()
export class ReportingService {
  /** C14. An unknown client, or another gym's, is `active: null, items: []`. */
  clientMemberships(tenantId: string, clientId: string, q: PageDto) {
    const limit = q.limit ?? 50;
    const after = decodeCursor(q.cursor);
    return withTenant(tenantId, async (tx) => {
      const { rows } = await tx.query<{ id: string; plan_name: string; starts_at: Date; ends_at: Date; status: string; final_price: string; currency: string; origin: string }>(
        `SELECT id, plan_name, starts_at, ends_at, status, final_price, currency, origin FROM memberships
          WHERE client_id = $1 AND ($2::timestamptz IS NULL OR (starts_at, id) < ($2, $3::uuid))
          ORDER BY starts_at DESC, id DESC LIMIT $4`,
        [clientId, after ? new Date(after[0]) : null, after?.[1] ?? null, limit + 1],
      );
      const active = await tx.query<{ id: string; plan_name: string; starts_at: Date; ends_at: Date; final_price: string; currency: string; branches: string[] }>(
        `SELECT m.id, m.plan_name, m.starts_at, m.ends_at, m.final_price, m.currency,
                COALESCE(array_agg(b.branch_id ORDER BY b.branch_id) FILTER (WHERE b.branch_id IS NOT NULL), '{}') AS branches
           FROM memberships m LEFT JOIN membership_branches b ON b.membership_id = m.id AND b.active
          WHERE m.client_id = $1 AND m.status = 'ACTIVE' AND m.ends_at > now()
          GROUP BY m.id`,
        [clientId],
      );
      const a = active.rows[0];
      const p = page(rows, limit, (r) => r.starts_at.toISOString());
      return {
        active: a
          ? { membershipId: a.id, planName: a.plan_name, startsAt: a.starts_at.toISOString(), endsAt: a.ends_at.toISOString(),
              finalPrice: Number(a.final_price), currency: a.currency, authorizedBranchIds: a.branches }
          : null,
        items: p.items.map((r) => ({ membershipId: r.id, planName: r.plan_name, startsAt: r.starts_at.toISOString(), endsAt: r.ends_at.toISOString(),
          status: r.status, finalPrice: Number(r.final_price), currency: r.currency, origin: r.origin })),
        nextCursor: p.nextCursor,
      };
    });
  }

  /** C15. Active memberships ending in [from, to), optionally authorizing a branch. */
  expiring(tenantId: string, q: ExpiringDto) {
    const limit = q.limit ?? 50;
    const after = decodeCursor(q.cursor);
    return withTenant(tenantId, async (tx) => {
      const { rows } = await tx.query<{ id: string; client_id: string; ends_at: Date }>(
        `SELECT m.id, m.client_id, m.ends_at FROM memberships m
          WHERE m.status = 'ACTIVE' AND m.ends_at >= $1 AND m.ends_at < $2
            AND ($3::uuid IS NULL OR EXISTS (SELECT 1 FROM membership_branches b WHERE b.membership_id = m.id AND b.branch_id = $3 AND b.active))
            AND ($4::timestamptz IS NULL OR (m.ends_at, m.id) > ($4, $5::uuid))
          ORDER BY m.ends_at, m.id LIMIT $6`,
        [new Date(q.from), new Date(q.to), q.branchId ?? null, after ? new Date(after[0]) : null, after?.[1] ?? null, limit + 1],
      );
      const p = page(rows, limit, (r) => r.ends_at.toISOString());
      return { items: p.items.map((r) => ({ membershipId: r.id, clientId: r.client_id, endsAt: r.ends_at.toISOString() })), nextCursor: p.nextCursor };
    });
  }

  /** C16, payments in [from, to). */
  payments(tenantId: string, q: PeriodDto) {
    const limit = q.limit ?? 50;
    const after = decodeCursor(q.cursor);
    return withTenant(tenantId, async (tx) => {
      const { rows } = await tx.query<{ id: string; client_id: string; amount: string; currency: string; paid_at: Date; method: string; branch_id: string | null; staff: string; receipt_number: number }>(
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

  /** C16, outstanding charges: only renewals are ever pending; voided never appear. */
  outstanding(tenantId: string, q: OutstandingDto) {
    const limit = q.limit ?? 50;
    const after = decodeCursor(q.cursor);
    return withTenant(tenantId, async (tx) => {
      const { rows } = await tx.query<{ id: string; client_id: string; amount: string; currency: string; due_at: Date | null; overdue: boolean; origin: string; created_at: Date }>(
        `SELECT id, client_id, amount, currency, due_at, origin, created_at,
                (due_at IS NOT NULL AND due_at < now()) AS overdue
           FROM charges
          WHERE status = 'PENDING' AND (NOT $1::boolean OR (due_at IS NOT NULL AND due_at < now()))
            AND ($2::timestamptz IS NULL OR (created_at, id) > ($2, $3::uuid))
          ORDER BY created_at, id LIMIT $4`,
        [q.overdueOnly ?? false, after ? new Date(after[0]) : null, after?.[1] ?? null, limit + 1],
      );
      const p = page(rows, limit, (r) => r.created_at.toISOString());
      return {
        items: p.items.map((r) => ({ chargeId: r.id, clientId: r.client_id, amount: Number(r.amount), currency: r.currency,
          dueAt: r.due_at?.toISOString() ?? null, overdue: r.overdue, origin: r.origin })),
        nextCursor: p.nextCursor,
      };
    });
  }

  /**
   * C16, revenue in [from, to), by method, by branch of sale, or not at all.
   * Two currencies are never added: refused, or - with `perCurrency` - kept apart.
   */
  revenue(tenantId: string, q: RevenueDto) {
    return withTenant(tenantId, async (tx) => {
      const { rows } = await tx.query<{ currency: string; key: string | null; total: string }>(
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

  /** C24, enrollments in [from, to), optionally at a branch. */
  enrollments(tenantId: string, q: PeriodDto) {
    const limit = q.limit ?? 50;
    const after = decodeCursor(q.cursor);
    return withTenant(tenantId, async (tx) => {
      const filter = `enrolled_at >= $1 AND enrolled_at < $2 AND ($3::uuid IS NULL OR branch_id = $3)`;
      const args = [new Date(q.from), new Date(q.to), q.branchId ?? null];
      const count = (await tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM enrollments WHERE ${filter}`, args)).rows[0].n;
      const { rows } = await tx.query<{ id: string; client_id: string; branch_id: string; enrolled_at: Date }>(
        `SELECT id, client_id, branch_id, enrolled_at FROM enrollments
          WHERE ${filter} AND ($4::timestamptz IS NULL OR (enrolled_at, id) > ($4, $5::uuid))
          ORDER BY enrolled_at, id LIMIT $6`,
        [...args, after ? new Date(after[0]) : null, after?.[1] ?? null, limit + 1],
      );
      const p = page(rows, limit, (r) => r.enrolled_at.toISOString());
      return {
        count,
        items: p.items.map((r) => ({ enrollmentId: r.id, clientId: r.client_id, branchId: r.branch_id, enrolledAt: r.enrolled_at.toISOString() })),
        nextCursor: p.nextCursor,
      };
    });
  }

  /** C25, memberships started (by origin), ended and expired in [from, to), by plan; `branchId` is the selling branch. */
  movements(tenantId: string, q: MovementsDto) {
    return withTenant(tenantId, async (tx) => {
      const { rows } = await tx.query<{ plan_name: string; enrollments: number; renewals: number; ended: number; expired: number }>(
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

  /** C26, the active membership of each of up to 500 clients; those without one are absent. */
  activeMemberships(tenantId: string, q: ClientIdsDto) {
    return withTenant(tenantId, async (tx) => {
      const { rows } = await tx.query<{ client_id: string; id: string; plan_name: string; ends_at: Date }>(
        `SELECT client_id, id, plan_name, ends_at FROM memberships
          WHERE client_id = ANY($1::uuid[]) AND status = 'ACTIVE' AND ends_at > now()`,
        [q.clientIds],
      );
      return { items: rows.map((r) => ({ clientId: r.client_id, membershipId: r.id, planName: r.plan_name, endsAt: r.ends_at.toISOString() })) };
    });
  }
}

/** contracts/reporting.md. */
@Controller('internal/v1')
export class ReportingController {
  constructor(private readonly reporting: ReportingService) {}

  @Get('clients/:clientId/memberships')
  @RequiresServiceScope('billing:client-memberships')
  clientMemberships(@Param('clientId', ParseUUIDPipe) clientId: string, @Query() q: PageDto, @Req() req: ServiceRequest) {
    return this.reporting.clientMemberships(req.tenantId!, clientId, q);
  }

  @Get('memberships/expiring')
  @RequiresServiceScope('billing:expiring-memberships')
  expiring(@Query() q: ExpiringDto, @Req() req: ServiceRequest) {
    return this.reporting.expiring(req.tenantId!, q);
  }

  @Get('payments')
  @RequiresServiceScope('billing:payments')
  payments(@Query() q: PeriodDto, @Req() req: ServiceRequest) {
    return this.reporting.payments(req.tenantId!, q);
  }

  @Get('charges/outstanding')
  @RequiresServiceScope('billing:payments')
  outstanding(@Query() q: OutstandingDto, @Req() req: ServiceRequest) {
    return this.reporting.outstanding(req.tenantId!, q);
  }

  @Get('enrollments')
  @RequiresServiceScope('billing:enrollments')
  enrollments(@Query() q: PeriodDto, @Req() req: ServiceRequest) {
    return this.reporting.enrollments(req.tenantId!, q);
  }

  @Get('memberships/movements')
  @RequiresServiceScope('billing:movements')
  movements(@Query() q: MovementsDto, @Req() req: ServiceRequest) {
    return this.reporting.movements(req.tenantId!, q);
  }

  @Post('clients/active-memberships')
  @HttpCode(200)
  @RequiresServiceScope('billing:client-memberships')
  activeMemberships(@Body() q: ClientIdsDto, @Req() req: ServiceRequest) {
    return this.reporting.activeMemberships(req.tenantId!, q);
  }

  @Get('revenue/summary')
  @RequiresServiceScope('billing:payments')
  revenue(@Query() q: RevenueDto, @Req() req: ServiceRequest) {
    return this.reporting.revenue(req.tenantId!, q);
  }
}

@Module({ controllers: [ReportingController], providers: [ReportingService] })
export class ReportingModule {}
