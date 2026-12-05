/** One request's W3C trace context, and its tenant once established. */
export interface RequestContext {
  readonly traceId: string;
  readonly spanId: string;
  tenantId?: string;
}
