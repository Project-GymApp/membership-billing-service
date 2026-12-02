import { randomUUID } from 'node:crypto';
import type { Tx } from '../database/db';
import { outboundTraceparent } from '../observability/correlation';

/**
 * Writes an event into `outbox` inside the caller's transaction, so it exists
 * exactly when the change does (FR-041, research R-414). The row holds 001's
 * whole envelope; absent values are JSON null, never "" (the defect 006 found
 * in 002 and 003).
 */
export type BillingEvent =
  | 'billing.enrollment.completed'
  | 'billing.membership.created'
  | 'billing.membership.renewed'
  | 'billing.membership.expired'
  | 'billing.membership.ended'
  | 'billing.charge.created'
  | 'billing.charge.settled'
  | 'billing.charge.voided'
  | 'billing.payment.registered';

export interface Announcement {
  readonly tenantId: string;
  readonly eventType: BillingEvent;
  /** The acting staff member; null for an expiry (a SYSTEM action). */
  readonly actorStaffId: string | null;
  readonly payload: Record<string, unknown>;
  /** When it happened, if not now (001 events.md, occurredAt). */
  readonly occurredAt?: Date;
}

export async function announce(tx: Tx, a: Announcement): Promise<string> {
  const eventId = randomUUID();
  const occurredAt = a.occurredAt ?? new Date();
  const envelope = {
    eventId,
    eventType: a.eventType,
    eventVersion: 1,
    tenantId: a.tenantId,
    occurredAt: occurredAt.toISOString(),
    actorType: a.actorStaffId ? 'STAFF' : 'SYSTEM',
    actorStaffId: a.actorStaffId,
    traceparent: outboundTraceparent(),
    payload: a.payload,
  };
  await tx.query('INSERT INTO outbox (id, tenant_id, event_type, payload, occurred_at) VALUES ($1, $2, $3, $4, $5)', [
    eventId,
    a.tenantId,
    a.eventType,
    JSON.stringify(envelope),
    occurredAt,
  ]);
  return eventId;
}
