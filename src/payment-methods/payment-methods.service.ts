import { randomUUID } from 'node:crypto';
import type { EntityManager } from 'typeorm';
import type { QueryDeepPartialEntity } from 'typeorm/query-builder/QueryPartialEntity';
import { Injectable } from '@nestjs/common';
import { pgCode, pgConstraint } from '../common/concurrency';
import { ApiError } from '../common/errors/api-error';
import type { Session } from '../common/interfaces/session.interface';
import { TenantTransaction } from '../database/tenant-transaction.service';
import type { CreatePaymentMethodDto } from './dto/create-payment-method.dto';
import type { ListPaymentMethodsDto } from './dto/list-payment-methods.dto';
import type { UpdatePaymentMethodDto } from './dto/update-payment-method.dto';
import { PaymentMethod } from './entities/payment-method.entity';
import type { PaymentMethodView } from './interfaces/payment-method-view.interface';

const NAME_KEY = 'lower(btrim(CAST(:name AS text)))';

const view = (m: PaymentMethod): PaymentMethodView => ({
  paymentMethodId: m.id,
  name: m.name,
  description: m.description,
  displayOrder: m.displayOrder,
  kind: m.kind,
  status: m.status,
  version: m.version,
});

const nameTaken = () => ApiError.conflict('name-taken', 'This gym already has a payment method with that name');

@Injectable()
export class PaymentMethodsService {
  constructor(private readonly transaction: TenantTransaction) {}

  list(s: Session, q: ListPaymentMethodsDto): Promise<{ items: PaymentMethodView[] }> {
    return this.transaction.run(s.tenantId, async (em) => {
      const rows = await em.find(PaymentMethod, {
        where: q.status ? { status: q.status } : {},
        order: { displayOrder: 'ASC', nameKey: 'ASC', id: 'ASC' },
      });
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
        await em
          .createQueryBuilder()
          .insert()
          .into(PaymentMethod)
          .values({
            id, tenantId: s.tenantId, name: dto.name, nameKey: () => NAME_KEY,
            description: dto.description ?? null, displayOrder: dto.displayOrder ?? 0,
          })
          .setParameter('name', dto.name)
          .execute();
        return view(await find(em, id));
      }),
    );
  }

  async update(s: Session, id: string, version: number, dto: UpdatePaymentMethodDto): Promise<PaymentMethodView> {
    return unique(() =>
      this.transaction.run(s.tenantId, async (em) => {
        const row = await findEditable(em, id);
        if (row.version !== version) throw ApiError.preconditionFailed();
        const set: QueryDeepPartialEntity<PaymentMethod> = { version: () => 'version + 1', updatedAt: () => 'now()' };
        if (dto.name != null) Object.assign(set, { name: dto.name, nameKey: () => NAME_KEY });
        if (dto.description !== undefined) set.description = dto.description ?? null;
        if (dto.displayOrder != null) set.displayOrder = dto.displayOrder;
        await em
          .createQueryBuilder()
          .update(PaymentMethod)
          .set(set)
          .where('id = :id', { id })
          .setParameters(dto.name != null ? { name: dto.name } : {})
          .execute();
        return view(await find(em, id));
      }),
    );
  }

  setStatus(s: Session, id: string, version: number, status: 'ACTIVE' | 'INACTIVE'): Promise<PaymentMethodView> {
    return this.transaction.run(s.tenantId, async (em) => {
      const row = await findEditable(em, id);
      if (row.version !== version) throw ApiError.preconditionFailed();
      if (row.status === status) return view(row);
      await em.update(PaymentMethod, { id }, { status, version: () => 'version + 1', updatedAt: () => 'now()' });
      return view(await find(em, id));
    });
  }
}

async function findEditable(em: EntityManager, id: string): Promise<PaymentMethod> {
  const row = await find(em, id, true);
  if (row.kind === 'ONLINE') throw ApiError.unprocessable('payment-method-not-active', 'Online payments are not a method of the front desk');
  return row;
}

async function find(em: EntityManager, id: string, lock = false): Promise<PaymentMethod> {
  const row = await em.findOne(PaymentMethod, { where: { id }, ...(lock && { lock: { mode: 'pessimistic_write' as const } }) });
  if (!row) throw ApiError.notFound();
  return row;
}

async function unique<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (err) {
    if (pgCode(err) === '23505' && pgConstraint(err) === 'payment_methods_tenant_name') throw nameTaken();
    throw err;
  }
}
