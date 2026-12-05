import { randomUUID } from 'node:crypto';
import type { EntityManager } from 'typeorm';
import { Injectable } from '@nestjs/common';
import { outboundTraceparent } from '../observability/correlation';
import type { Announcement } from './interfaces/announcement.interface';

/**
 * Writes an event into `outbox` inside the caller's transaction, so it exists
 * exactly when the change does. The row holds the platform's whole event
 * envelope; absent values are JSON null, never "".
 */
@Injectable()
export class OutboxService {
  async announce(em: EntityManager, a: Announcement): Promise<string> {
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
    await em.query('INSERT INTO outbox (id, tenant_id, event_type, payload, occurred_at) VALUES ($1, $2, $3, $4, $5)', [
      eventId,
      a.tenantId,
      a.eventType,
      JSON.stringify(envelope),
      occurredAt,
    ]);
    return eventId;
  }
}
