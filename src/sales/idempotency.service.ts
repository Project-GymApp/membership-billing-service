import { createHash } from 'node:crypto';
import type { EntityManager } from 'typeorm';
import { Injectable } from '@nestjs/common';
import { ApiError } from '../common/errors/api-error';
import { TenantTransaction } from '../database/tenant-transaction.service';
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
    const inserted = await em.query<unknown[]>(
      `INSERT INTO idempotency_keys (tenant_id, key, request_hash) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING RETURNING 1`,
      [req.tenantId, req.key, req.hash],
    );
    if (inserted.length === 1) return undefined;
    const stored = await this.read(em, req);
    if (!stored) throw ApiError.conflict('idempotency-key-reused', 'This Idempotency-Key is in use');
    return stored;
  }

  async record(em: EntityManager, req: IdempotentRequest, status: number, body: unknown): Promise<void> {
    await em.query('UPDATE idempotency_keys SET response_status = $3, response_body = $4 WHERE tenant_id = $1 AND key = $2', [
      req.tenantId,
      req.key,
      status,
      JSON.stringify(body),
    ]);
  }

  private async read(em: EntityManager, req: IdempotentRequest): Promise<Stored | undefined> {
    const rows = await em.query<{ request_hash: string; response_status: number | null; response_body: unknown }[]>(
      'SELECT request_hash, response_status, response_body FROM idempotency_keys WHERE tenant_id = $1 AND key = $2',
      [req.tenantId, req.key],
    );
    const row = rows[0];
    if (!row) return undefined;
    if (row.request_hash !== req.hash) throw ApiError.conflict('idempotency-key-reused', 'This Idempotency-Key was used for another request');
    if (row.response_status === null) return undefined;
    return { status: row.response_status, body: row.response_body };
  }
}
