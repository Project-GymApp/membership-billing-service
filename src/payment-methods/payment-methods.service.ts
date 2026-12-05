import { randomUUID } from 'node:crypto';
import type { EntityManager } from 'typeorm';
import { Injectable } from '@nestjs/common';
import { pgCode, pgConstraint } from '../common/concurrency';
import { ApiError } from '../common/errors/api-error';
import type { Session } from '../common/interfaces/session.interface';
import { TenantTransaction } from '../database/tenant-transaction.service';
import type { CreatePaymentMethodDto } from './dto/create-payment-method.dto';
import type { ListPaymentMethodsDto } from './dto/list-payment-methods.dto';
import type { UpdatePaymentMethodDto } from './dto/update-payment-method.dto';
import type { PaymentMethodRow } from './interfaces/payment-method-row.interface';
import type { PaymentMethodView } from './interfaces/payment-method-view.interface';

const view = (r: PaymentMethodRow): PaymentMethodView => ({
  paymentMethodId: r.id,
  name: r.name,
  description: r.description,
  displayOrder: r.display_order,
  status: r.status,
  version: r.version,
});

const nameTaken = () => ApiError.conflict('name-taken', 'This gym already has a payment method with that name');

/**
 * The gym's payment methods. Never deleted: deactivated, and past payments
 * keep naming theirs.
 */
@Injectable()
export class PaymentMethodsService {
  constructor(private readonly transaction: TenantTransaction) {}

  list(s: Session, q: ListPaymentMethodsDto): Promise<{ items: PaymentMethodView[] }> {
    return this.transaction.run(s.tenantId, async (em) => {
      const rows = await em.query<PaymentMethodRow[]>(
        'SELECT * FROM payment_methods WHERE ($1::text IS NULL OR status = $1) ORDER BY display_order, name_key, id',
        [q.status ?? null],
      );
      return { items: rows.map(view) };
    });
  }

  get(s: Session, id: string): Promise<PaymentMethodView> {
    return this.transaction.run(s.tenantId, async (em) => view(await find(em, id)));
  }

  async create(s: Session, dto: CreatePaymentMethodDto): Promise<PaymentMethodView> {
    const id = randomUUID();
    return unique(() =>
      this.transaction.run(s.tenantId, async (em) => {
        await em.query(
          `INSERT INTO payment_methods (id, tenant_id, name, name_key, description, display_order)
           VALUES ($1, $2, $3::text, lower(btrim($3::text)), $4, $5)`,
          [id, s.tenantId, dto.name, dto.description ?? null, dto.displayOrder ?? 0],
        );
        return view(await find(em, id));
      }),
    );
  }

  async update(s: Session, id: string, version: number, dto: UpdatePaymentMethodDto): Promise<PaymentMethodView> {
    return unique(() =>
      this.transaction.run(s.tenantId, async (em) => {
        const row = await find(em, id, true);
        if (row.version !== version) throw ApiError.preconditionFailed();
        await em.query(
          `UPDATE payment_methods SET name = COALESCE($2::text, name), name_key = lower(btrim(COALESCE($2::text, name))),
                  description = CASE WHEN $3::boolean THEN $4::text ELSE description END,
                  display_order = COALESCE($5, display_order), version = version + 1, updated_at = now()
            WHERE id = $1`,
          [id, dto.name ?? null, dto.description !== undefined, dto.description ?? null, dto.displayOrder ?? null],
        );
        return view(await find(em, id));
      }),
    );
  }

  /** Idempotent: setting the status it already has changes nothing. */
  setStatus(s: Session, id: string, version: number, status: 'ACTIVE' | 'INACTIVE'): Promise<PaymentMethodView> {
    return this.transaction.run(s.tenantId, async (em) => {
      const row = await find(em, id, true);
      if (row.version !== version) throw ApiError.preconditionFailed();
      if (row.status === status) return view(row);
      await em.query('UPDATE payment_methods SET status = $2, version = version + 1, updated_at = now() WHERE id = $1', [id, status]);
      return view(await find(em, id));
    });
  }
}

async function find(em: EntityManager, id: string, lock = false): Promise<PaymentMethodRow> {
  const rows = await em.query<PaymentMethodRow[]>(`SELECT * FROM payment_methods WHERE id = $1${lock ? ' FOR UPDATE' : ''}`, [id]);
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
