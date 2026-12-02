import { Controller, Get, Injectable, Module, Param, ParseUUIDPipe, Query, Req } from '@nestjs/common';
import { Transform, Type } from 'class-transformer';
import { IsBoolean, IsDateString, IsIn, IsInt, IsOptional, IsString, IsUUID, Matches, Max, Min } from 'class-validator';
import { decodeCursor, encodeCursor } from '../common/concurrency';
import { ApiError } from '../common/error.filter';
import { withTenant } from '../database/db';
import { RequiresServiceScope, type ServiceRequest } from '../security/service-token.guard';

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
}

export class OutstandingDto extends PageDto {
  @IsOptional() @Transform(({ value }) => (value === 'true' ? true : value === 'false' ? false : value)) @IsBoolean() overdueOnly?: boolean;
}

export class RevenueDto {
  @IsDateString({ strict: true }) from!: string;
  @IsDateString({ strict: true }) to!: string;
  @IsOptional() @IsIn(['method', 'none']) groupBy?: 'method' | 'none';
}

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
      const { rows } = await tx.query<{ id: string; client_id: string; amount: string; currency: string; paid_at: Date; method: string }>(
        `SELECT p.id, p.client_id, p.amount, p.currency, p.paid_at, m.name AS method
           FROM payments p JOIN payment_methods m ON m.id = p.payment_method_id
          WHERE p.paid_at >= $1 AND p.paid_at < $2 AND ($3::timestamptz IS NULL OR (p.paid_at, p.id) > ($3, $4::uuid))
          ORDER BY p.paid_at, p.id LIMIT $5`,
        [new Date(q.from), new Date(q.to), after ? new Date(after[0]) : null, after?.[1] ?? null, limit + 1],
      );
      const p = page(rows, limit, (r) => r.paid_at.toISOString());
      return {
        items: p.items.map((r) => ({ paymentId: r.id, clientId: r.client_id, amount: Number(r.amount), currency: r.currency,
          paidAt: r.paid_at.toISOString(), paymentMethodName: r.method })),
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

  /** C16, revenue in [from, to), by method or not at all. Two currencies are never added (contracts/reporting.md). */
  revenue(tenantId: string, q: RevenueDto) {
    return withTenant(tenantId, async (tx) => {
      const { rows } = await tx.query<{ currency: string; method: string; total: string }>(
        `SELECT p.currency, m.name AS method, sum(p.amount)::numeric(14,2)::text AS total
           FROM payments p JOIN payment_methods m ON m.id = p.payment_method_id
          WHERE p.paid_at >= $1 AND p.paid_at < $2
          GROUP BY p.currency, m.name ORDER BY m.name`,
        [new Date(q.from), new Date(q.to)],
      );
      const currencies = new Set(rows.map((r) => r.currency));
      if (currencies.size > 1) throw ApiError.conflict('mixed-currency', 'Payments in this period are in more than one currency');
      const total = rows.reduce((s, r) => s + Math.round(Number(r.total) * 100), 0) / 100;
      return {
        currency: rows[0]?.currency ?? null,
        total,
        groups: q.groupBy === 'method' ? rows.map((r) => ({ key: r.method, total: Number(r.total) })) : [],
      };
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

  @Get('revenue/summary')
  @RequiresServiceScope('billing:payments')
  revenue(@Query() q: RevenueDto, @Req() req: ServiceRequest) {
    return this.reporting.revenue(req.tenantId!, q);
  }
}

@Module({ controllers: [ReportingController], providers: [ReportingService] })
export class ReportingModule {}
