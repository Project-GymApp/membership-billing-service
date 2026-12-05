import type { Request } from 'express';

/**
 * A verified staff session. The gym comes from the token's
 * `tenant` claim and nowhere else.
 */
export interface Session {
  readonly tenantId: string;
  readonly staffId: string;
  readonly perms: readonly string[];
  /** The raw token, forwarded to Organization. */
  readonly token: string;
}

export type AuthenticatedRequest = Request & { auth: Session };
