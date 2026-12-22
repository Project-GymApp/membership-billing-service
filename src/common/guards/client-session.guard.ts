import { type CanActivate, type ExecutionContext, Injectable } from '@nestjs/common';
import type { Request } from 'express';
import { isUUID } from 'class-validator';
import { jwtVerify } from 'jose';
import { setContextTenant } from '../../observability/correlation';
import { Keys } from '../../security/keys.service';
import { ApiError } from '../errors/api-error';
import type { ClientSession } from '../interfaces/client-session.interface';

@Injectable()
export class ClientSessionGuard implements CanActivate {
  constructor(private readonly keys: Keys) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<Request & { client?: ClientSession }>();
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
    const { tenant, client, staff, perms, token_use: tokenUse } = payload as Record<string, unknown>;
    if (tokenUse !== undefined || staff !== undefined || perms !== undefined) throw ApiError.unauthorized();
    if (typeof tenant !== 'string' || !isUUID(tenant, 'loose')) throw ApiError.unauthorized();
    if (typeof client !== 'string' || !isUUID(client, 'loose')) throw ApiError.unauthorized();

    req.client = { tenantId: tenant.toLowerCase(), clientId: client.toLowerCase() };
    setContextTenant(req.client.tenantId);
    return true;
  }
}
