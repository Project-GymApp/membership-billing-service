/** The identifiers a log line may carry; anything else is dropped. */
export interface LogContext {
  readonly tenantId?: string;
  readonly eventId?: string;
  readonly eventType?: string;
  readonly producer?: string;
  readonly reason?: string;
  readonly outcome?: string;
  readonly detail?: string;
}
