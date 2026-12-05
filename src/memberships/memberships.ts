import { Body, Controller, Get, Headers, HttpCode, Injectable, Module, Param, ParseUUIDPipe, Post, Put, Query, Req, Res } from '@nestjs/common';
import { Transform, Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, ArrayUnique, IsArray, IsDateString, IsInt, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min } from 'class-validator';
import type { Response } from 'express';
import { Dependencies } from '../clients/dependencies';
import { decodeCursor, encodeCursor, etag, ifMatch } from '../common/concurrency';
import { ApiError } from '../common/errors/api-error';
import { type Tx, withTenant } from '../database/db';
import { announce } from '../messaging/outbox';
import { RequiresPermission } from '../common/decorators/requires-permission.decorator';
import type { AuthenticatedRequest, Session } from '../common/interfaces/session.interface';
import { type MembershipRow, type MembershipView, authorizedBranches, membershipView } from './records';

/**
 * Memberships as staff see and manage them (US2, US5, US6; FR-008, FR-010,
 * FR-012-FR-014). Every value shown is the membership's own record; Catalog is
 * never asked (FR-005). Only an ACTIVE membership can change, and only its
 * authorized branches and whether it has ended.
 */
const Trim = () => Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value));

export class SetBranchesDto {
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(100) @ArrayUnique() @IsUUID('all', { each: true }) branchIds!: string[];
}

export class EndDto {
  @IsOptional() @Trim() @IsString() @MaxLength(500) reason?: string;
}

export class EndingQueryDto {
  @IsDateString({ strict: true }) endingFrom!: string;
  @IsDateString({ strict: true }) endingTo!: string;
  @IsOptional() @IsUUID() branchId?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(200) limit?: number;
  @IsOptional() @IsString() @Matches(/^[A-Za-z0-9_-]{1,300}$/) cursor?: string;
}

const notActive = () => ApiError.conflict('membership-not-active', 'Only an active membership can change');

@Injectable()
export class MembershipsService {
  constructor(private readonly deps: Dependencies) {}

  /** The client's enrollment, active membership and full history, newest first (FR-013). */
  forClient(s: Session, clientId: string) {
    return withTenant(s.tenantId, async (tx) => {
      const enrollment = await tx.query<{ id: string; branch_id: string; enrollment_fee: string; currency: string; enrolled_at: Date }>(
        'SELECT id, branch_id, enrollment_fee, currency, enrolled_at FROM enrollments WHERE client_id = $1', [clientId]);
      const { rows } = await tx.query<MembershipRow>(
        'SELECT * FROM memberships WHERE client_id = $1 ORDER BY starts_at DESC, created_at DESC', [clientId]);
      const branches = await authorizedBranches(tx, rows.map((r) => r.id));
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
    return withTenant(s.tenantId, async (tx) => view(tx, await find(tx, id)));
  }

  /** Active memberships ending in [from, to), optionally authorizing a branch (FR-014). */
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
      const branches = await authorizedBranches(tx, page.map((r) => r.id));
      const last = page[page.length - 1];
      return {
        items: page.map((r) => membershipView(r, branches.get(r.id)!)),
        nextCursor: rows.length > limit && last ? encodeCursor(last.ends_at.toISOString(), last.id) : null,
      };
    });
  }

  /** FR-008: any non-empty set of the gym's branches; new ones confirmed with Organization first. */
  async setBranches(s: Session, id: string, version: number, dto: SetBranchesDto): Promise<MembershipView> {
    const current = await this.get(s, id);
    if (current.version !== version) throw ApiError.preconditionFailed();
    if (current.status !== 'ACTIVE') throw notActive();
    const adding = dto.branchIds.filter((b) => !current.authorizedBranchIds.includes(b));
    // Before the transaction (001 FR-242); a branch since closed may stay or go, but not be added.
    for (const b of adding) await this.deps.activeBranch(b, s.token);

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
      return view(tx, await find(tx, id));
    });
  }

  /** FR-012: ends an active membership now; price, charges and payment untouched; announced (FR-040). */
  end(s: Session, id: string, version: number, dto: EndDto): Promise<MembershipView> {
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
      await announce(tx, {
        tenantId: s.tenantId,
        eventType: 'billing.membership.ended',
        actorStaffId: s.staffId,
        payload: { membershipId: id, clientId: row.client_id, reason: dto.reason || null },
      });
      return view(tx, await find(tx, id));
    });
  }
}

/** ACTIVE and not yet past its end: the sweeper may not have reached it (research R-409). */
const isActiveNow = (m: MembershipView) => m.status === 'ACTIVE' && Date.parse(m.endsAt) > Date.now();

async function find(tx: Tx, id: string, lock = false): Promise<MembershipRow> {
  const { rows } = await tx.query<MembershipRow>(`SELECT * FROM memberships WHERE id = $1${lock ? ' FOR UPDATE' : ''}`, [id]);
  if (!rows[0]) throw ApiError.notFound();
  return rows[0];
}

async function view(tx: Tx, row: MembershipRow): Promise<MembershipView> {
  return membershipView(row, (await authorizedBranches(tx, [row.id])).get(row.id)!);
}

/** contracts/staff-api.md - memberships. */
@Controller('api/v1')
export class MembershipsController {
  constructor(private readonly memberships: MembershipsService) {}

  @Get('clients/:clientId/memberships')
  @RequiresPermission('memberships.read')
  forClient(@Param('clientId', ParseUUIDPipe) clientId: string, @Req() req: AuthenticatedRequest) {
    return this.memberships.forClient(req.auth, clientId);
  }

  @Get('memberships')
  @RequiresPermission('memberships.read')
  ending(@Query() q: EndingQueryDto, @Req() req: AuthenticatedRequest) {
    return this.memberships.ending(req.auth, q);
  }

  @Get('memberships/:id')
  @RequiresPermission('memberships.read')
  async get(@Param('id', ParseUUIDPipe) id: string, @Req() req: AuthenticatedRequest, @Res({ passthrough: true }) res: Response) {
    return tagged(res, await this.memberships.get(req.auth, id));
  }

  @Put('memberships/:id/branches')
  @RequiresPermission('memberships.write')
  async setBranches(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SetBranchesDto,
    @Headers('if-match') match: string | undefined,
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: Response,
  ) {
    return tagged(res, await this.memberships.setBranches(req.auth, id, ifMatch(match), dto));
  }

  @Post('memberships/:id/end')
  @HttpCode(200)
  @RequiresPermission('memberships.write')
  async end(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: EndDto,
    @Headers('if-match') match: string | undefined,
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: Response,
  ) {
    return tagged(res, await this.memberships.end(req.auth, id, ifMatch(match), dto));
  }
}

function tagged(res: Response, v: MembershipView): MembershipView {
  res.setHeader('ETag', etag(v.version));
  return v;
}

@Module({ controllers: [MembershipsController], providers: [MembershipsService] })
export class MembershipsModule {}
