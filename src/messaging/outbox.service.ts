import { randomUUID } from 'node:crypto';
import type { EntityManager } from 'typeorm';
import { Injectable } from '@nestjs/common';
import { outboundTraceparent } from '../observability/correlation';
import { Outbox } from './entities/outbox.entity';
import type { Announcement } from './interfaces/announcement.interface';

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
      actorType: a.actorStaffId ? 'STAFF' : a.byClient ? 'CLIENT' : 'SYSTEM',
      actorStaffId: a.actorStaffId,
      traceparent: outboundTraceparent(),
      payload: a.payload,
    };
    await em.insert(Outbox, { id: eventId, tenantId: a.tenantId, eventType: a.eventType, payload: envelope, occurredAt });
    return eventId;
  }
}
