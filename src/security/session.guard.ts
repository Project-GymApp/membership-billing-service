import {
  type CanActivate,
  type ExecutionContext,
  Injectable,
  SetMetadata,
  UseGuards,
  applyDecorators,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { jwtVerify } from 'jose';
import { ApiError } from '../common/error.filter';
import { setContextTenant } from '../observability/correlation';
import { Keys } from './keys';

/**
 * Staff sessions (001 tokens.md). The gym comes from the verified token's
 * `tenant` claim and nowhere else. A token carrying `token_use` is a service
 * token, never a session (001 C21), and is refused.
 */
export interface Session {
  readonly tenantId: string;
  readonly staffId: string;
  readonly perms: readonly string[];
  /** The raw token, forwarded to Organization's C5 and C6 (research R-404). */
  readonly token: string;
}

export type AuthenticatedRequest = Request & { auth: Session };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PERMISSION = 'virtue:permission';

@Injectable()
export class SessionGuard implements CanActivate {
  constructor(private readonly keys: Keys) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<Request & { auth?: Session }>();
    const token = /^Bearer ([A-Za-z0-9._-]+)$/.exec(req.header('authorization') ?? '')?.[1];
    if (!token) throw ApiError.unauthorized();

    let payload;
    try {
      ({ payload } = await jwtVerify(token, this.keys.jwks, {
        algorithms: ['RS256'],
        issuer: 'virtue-auth',
        clockTolerance: 30,
        requiredClaims: ['exp'],
      }));
    } catch {
      throw ApiError.unauthorized();
    }
    const { tenant, staff, perms, token_use: tokenUse } = payload as Record<string, unknown>;
    if (tokenUse !== undefined) throw ApiError.unauthorized();
    if (typeof tenant !== 'string' || !UUID.test(tenant)) throw ApiError.unauthorized();
    if (typeof staff !== 'string' || !UUID.test(staff)) throw ApiError.unauthorized();

    req.auth = {
      tenantId: tenant.toLowerCase(),
      staffId: staff.toLowerCase(),
      perms: Array.isArray(perms) ? perms.filter((p): p is string => typeof p === 'string') : [],
      token,
    };
    setContextTenant(req.auth.tenantId);
    return true;
  }
}

@Injectable()
export class PermissionGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const codes = this.reflector.getAllAndOverride<string[] | undefined>(PERMISSION, [context.getHandler(), context.getClass()]);
    const req = context.switchToHttp().getRequest<Partial<AuthenticatedRequest>>();
    if (!codes?.length || !req.auth || !codes.some((c) => req.auth!.perms.includes(c))) throw ApiError.forbidden();
    return true;
  }
}

/**
 * A session holding any of `codes` (research R-412: a seller must see payment
 * methods to choose one). One decorator applies both guards, so neither can be
 * forgotten.
 */
export function RequiresPermission(...codes: string[]): MethodDecorator & ClassDecorator {
  return applyDecorators(SetMetadata(PERMISSION, codes), UseGuards(SessionGuard, PermissionGuard));
}
