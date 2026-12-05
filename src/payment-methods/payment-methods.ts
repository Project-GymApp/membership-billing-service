import { randomUUID } from 'node:crypto';
import { Body, Controller, Get, Headers, HttpCode, Injectable, Module, Param, ParseUUIDPipe, Patch, Post, Query, Req, Res } from '@nestjs/common';
import { Transform, Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min, MinLength } from 'class-validator';
import type { Response } from 'express';
import { etag, ifMatch, pgCode, pgConstraint } from '../common/concurrency';
import { ApiError } from '../common/errors/api-error';
import { type Tx, withTenant } from '../database/db';
import { RequiresPermission } from '../common/decorators/requires-permission.decorator';
import type { AuthenticatedRequest, Session } from '../common/interfaces/session.interface';

/**
 * The gym's payment methods (US7, FR-030). Never deleted: deactivated, and
 * past payments keep naming theirs.
 */
const Trim = () => Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value));

export class CreatePaymentMethodDto {
  @Trim() @IsString() @MinLength(1) @MaxLength(60) name!: string;
  @IsOptional() @IsString() @MaxLength(500) description?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(10_000) displayOrder?: number;
}

export class UpdatePaymentMethodDto {
  @IsOptional() @Trim() @IsString() @MinLength(1) @MaxLength(60) name?: string;
  @IsOptional() @IsString() @MaxLength(500) description?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(10_000) displayOrder?: number;
}

export class ListPaymentMethodsDto {
  @IsOptional() @IsIn(['ACTIVE', 'INACTIVE']) status?: 'ACTIVE' | 'INACTIVE';
}

interface Row {
  id: string;
  name: string;
  description: string | null;
  display_order: number;
  status: 'ACTIVE' | 'INACTIVE';
  version: number;
}

const view = (r: Row) => ({
  paymentMethodId: r.id,
  name: r.name,
  description: r.description,
  displayOrder: r.display_order,
  status: r.status,
  version: r.version,
});
type View = ReturnType<typeof view>;

const nameTaken = () => ApiError.conflict('name-taken', 'This gym already has a payment method with that name');

@Injectable()
export class PaymentMethodsService {
  list(s: Session, q: ListPaymentMethodsDto): Promise<{ items: View[] }> {
    return withTenant(s.tenantId, async (tx) => {
      const { rows } = await tx.query<Row>(
        'SELECT * FROM payment_methods WHERE ($1::text IS NULL OR status = $1) ORDER BY display_order, name_key, id',
        [q.status ?? null],
      );
      return { items: rows.map(view) };
    });
  }

  get(s: Session, id: string): Promise<View> {
    return withTenant(s.tenantId, async (tx) => view(await find(tx, id)));
  }

  async create(s: Session, dto: CreatePaymentMethodDto): Promise<View> {
    const id = randomUUID();
    return unique(() =>
      withTenant(s.tenantId, async (tx) => {
        await tx.query(
          `INSERT INTO payment_methods (id, tenant_id, name, name_key, description, display_order)
           VALUES ($1, $2, $3::text, lower(btrim($3::text)), $4, $5)`,
          [id, s.tenantId, dto.name, dto.description ?? null, dto.displayOrder ?? 0],
        );
        return view(await find(tx, id));
      }),
    );
  }

  async update(s: Session, id: string, version: number, dto: UpdatePaymentMethodDto): Promise<View> {
    return unique(() =>
      withTenant(s.tenantId, async (tx) => {
        const row = await find(tx, id, true);
        if (row.version !== version) throw ApiError.preconditionFailed();
        await tx.query(
          `UPDATE payment_methods SET name = COALESCE($2::text, name), name_key = lower(btrim(COALESCE($2::text, name))),
                  description = CASE WHEN $3::boolean THEN $4::text ELSE description END,
                  display_order = COALESCE($5, display_order), version = version + 1, updated_at = now()
            WHERE id = $1`,
          [id, dto.name ?? null, dto.description !== undefined, dto.description ?? null, dto.displayOrder ?? null],
        );
        return view(await find(tx, id));
      }),
    );
  }

  /** Idempotent: setting the status it already has changes nothing. */
  setStatus(s: Session, id: string, version: number, status: 'ACTIVE' | 'INACTIVE'): Promise<View> {
    return withTenant(s.tenantId, async (tx) => {
      const row = await find(tx, id, true);
      if (row.version !== version) throw ApiError.preconditionFailed();
      if (row.status === status) return view(row);
      await tx.query('UPDATE payment_methods SET status = $2, version = version + 1, updated_at = now() WHERE id = $1', [id, status]);
      return view(await find(tx, id));
    });
  }
}

async function find(tx: Tx, id: string, lock = false): Promise<Row> {
  const { rows } = await tx.query<Row>(`SELECT * FROM payment_methods WHERE id = $1${lock ? ' FOR UPDATE' : ''}`, [id]);
  if (!rows[0]) throw ApiError.notFound();
  return rows[0];
}

async function unique<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (err) {
    if (pgCode(err) === '23505' && pgConstraint(err) === 'payment_methods_tenant_name') throw nameTaken();
    throw err;
  }
}

/** contracts/staff-api.md - payment methods. */
@Controller('api/v1/payment-methods')
export class PaymentMethodsController {
  constructor(private readonly methods: PaymentMethodsService) {}

  @Get()
  @RequiresPermission('sales.write', 'payments.read', 'payment_methods.write')
  list(@Query() q: ListPaymentMethodsDto, @Req() req: AuthenticatedRequest) {
    return this.methods.list(req.auth, q);
  }

  @Get(':id')
  @RequiresPermission('sales.write', 'payments.read', 'payment_methods.write')
  async get(@Param('id', ParseUUIDPipe) id: string, @Req() req: AuthenticatedRequest, @Res({ passthrough: true }) res: Response) {
    return tagged(res, await this.methods.get(req.auth, id));
  }

  @Post()
  @RequiresPermission('payment_methods.write')
  async create(@Body() dto: CreatePaymentMethodDto, @Req() req: AuthenticatedRequest, @Res({ passthrough: true }) res: Response) {
    return tagged(res, await this.methods.create(req.auth, dto));
  }

  @Patch(':id')
  @RequiresPermission('payment_methods.write')
  async update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdatePaymentMethodDto,
    @Headers('if-match') match: string | undefined,
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: Response,
  ) {
    return tagged(res, await this.methods.update(req.auth, id, ifMatch(match), dto));
  }

  @Post(':id/deactivate')
  @HttpCode(200)
  @RequiresPermission('payment_methods.write')
  async deactivate(@Param('id', ParseUUIDPipe) id: string, @Headers('if-match') match: string | undefined, @Req() req: AuthenticatedRequest, @Res({ passthrough: true }) res: Response) {
    return tagged(res, await this.methods.setStatus(req.auth, id, ifMatch(match), 'INACTIVE'));
  }

  @Post(':id/reactivate')
  @HttpCode(200)
  @RequiresPermission('payment_methods.write')
  async reactivate(@Param('id', ParseUUIDPipe) id: string, @Headers('if-match') match: string | undefined, @Req() req: AuthenticatedRequest, @Res({ passthrough: true }) res: Response) {
    return tagged(res, await this.methods.setStatus(req.auth, id, ifMatch(match), 'ACTIVE'));
  }
}

function tagged(res: Response, v: View): View {
  res.setHeader('ETag', etag(v.version));
  return v;
}

@Module({ controllers: [PaymentMethodsController], providers: [PaymentMethodsService] })
export class PaymentMethodsModule {}
