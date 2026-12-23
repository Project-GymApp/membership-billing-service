import type { BillingEvent } from './billing-event.interface';

export interface Announcement {
  readonly tenantId: string;
  readonly eventType: BillingEvent;
  readonly actorStaffId: string | null;
  readonly byClient?: boolean;
  readonly payload: Record<string, unknown>;
  readonly occurredAt?: Date;
}
