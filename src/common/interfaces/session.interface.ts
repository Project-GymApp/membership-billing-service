import type { Request } from 'express';

export interface Session {
  readonly tenantId: string;
  readonly staffId: string;
  readonly perms: readonly string[];
  readonly token: string;
}

export type AuthenticatedRequest = Request & { auth: Session };
