import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { ApiError } from '../common/errors/api-error';
import { TenantTransaction } from '../database/tenant-transaction.service';
import { IdempotencyKey } from './entities/idempotency-key.entity';
import type { IdempotentRequest } from './interfaces/idempotent-request.interface';
import type { Stored } from './interfaces/stored-answer.interface';

export function requireKey(header: string | undefined): string {
  const key = header?.trim();
  if (!key || key.length > 100) throw new ApiError(400, 'idempotency-key-required', 'Idempotency-Key is required', undefined, ['Idempotency-Key']);
  return key;
}

/** SHA-256 of the route and the body with keys sorted, so field order does not matter. */
export function requestHash(route: string, body: unknown): string {
  return createHash('sha256').update(`${route}\n${canonical(body)}`).digest('hex');
}

function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object') {
    return `{${Object.keys(v).sort().filter((k) => (v as Record<string, unknown>)[k] !== undefined)
      .map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`).join(',')}}`;
  }
  return JSON.stringify(v ?? null);
}

/**
 * Idempotency-Key. The key is claimed as the first statement of the sale's
 * transaction: a concurrent duplicate waits on the primary key until the first
 * commits, then reads its answer. A refused or rolled-back sale stores nothing,
 * so a retry is judged afresh. The same key with another request is
 * `409 idempotency-key-reused`.
 */
@Injectable()
export class IdempotencyService {
  constructor(private readonly transaction: TenantTransaction) {}

  /** Before any outbound call: a key already answered returns its answer at once. */
  async lookup(req: IdempotentRequest): Promise<Stored | undefined> {
    return this.transaction.run(req.tenantId, (em) => this.read(em, req));
  }

  /** First in the transaction. Undefined: this request owns the key and proceeds. */
  async claim(em: EntityManager, req: IdempotentRequest): Promise<Stored | undefined> {
    const { raw } = await em
      .createQueryBuilder()
      .insert()
      .into(IdempotencyKey)
      .values({ tenantId: req.tenantId, key: req.key, requestHash: req.hash })
      .orIgnore()
      .returning('key')
      .execute();
    if ((raw as unknown[]).length === 1) return undefined;
    const stored = await this.read(em, req);
    if (!stored) throw ApiError.conflict('idempotency-key-reused', 'This Idempotency-Key is in use');
    return stored;
  }

  async record(em: EntityManager, req: IdempotentRequest, status: number, body: unknown): Promise<void> {
    await em.update(IdempotencyKey, { tenantId: req.tenantId, key: req.key }, { responseStatus: status, responseBody: body as object });
  }

  private async read(em: EntityManager, req: IdempotentRequest): Promise<Stored | undefined> {
    const row = await em.findOne(IdempotencyKey, {
      select: { requestHash: true, responseStatus: true, responseBody: true },
      where: { tenantId: req.tenantId, key: req.key },
    });
    if (!row) return undefined;
    if (row.requestHash !== req.hash) throw ApiError.conflict('idempotency-key-reused', 'This Idempotency-Key was used for another request');
    if (row.responseStatus === null) return undefined;
    return { status: row.responseStatus, body: row.responseBody };
  }
}
