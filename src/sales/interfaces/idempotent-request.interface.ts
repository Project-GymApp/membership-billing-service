export interface IdempotentRequest {
  readonly tenantId: string;
  readonly key: string;
  readonly hash: string;
}
