/** A verified client session (013): the client in the token, and no permission. */
export interface ClientSession {
  readonly tenantId: string;
  readonly clientId: string;
}
