export interface RequestContext {
  readonly traceId: string;
  readonly spanId: string;
  tenantId?: string;
}
