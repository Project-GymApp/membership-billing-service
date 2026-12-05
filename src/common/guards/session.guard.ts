import { type CanActivate, type ExecutionContext, Injectable } from '@nestjs/common';
import type { Request } from 'express';
import { isUUID } from 'class-validator';
import { jwtVerify } from 'jose';
import { setContextTenant } from '../../observability/correlation';
import { Keys } from '../../security/keys.service';
import { ApiError } from '../errors/api-error';
import type { Session } from '../interfaces/session.interface';

/**
 * Staff sessions. The gym comes from the verified token's
 * `tenant` claim and nowhere else. A token carrying `token_use` is a service
 * token, never a session, and is refused.
 */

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
    if (typeof tenant !== 'string' || !isUUID(tenant, 'loose')) throw ApiError.unauthorized();
    if (typeof staff !== 'string' || !isUUID(staff, 'loose')) throw ApiError.unauthorized();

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
