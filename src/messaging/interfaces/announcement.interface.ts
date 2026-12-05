import type { BillingEvent } from './billing-event.interface';

export interface Announcement {
  readonly tenantId: string;
  readonly eventType: BillingEvent;
  /** The acting staff member; null for an expiry (a SYSTEM action). */
  readonly actorStaffId: string | null;
  readonly payload: Record<string, unknown>;
  /** When it happened, if not now. */
  readonly occurredAt?: Date;
}
