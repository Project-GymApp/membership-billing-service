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
 * 001 C21 for C14-C16 (FR-032): RS256, issuer, typ `svc+jwt`,
 * `token_use` service, audience `billing`, 30 s skew - else 401; the route's
 * scope - else 403. Only then is the gym header read.
 */
export const AUDIENCE = 'billing';
const SCOPE = 'virtue:scope';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface ServiceRequest extends Request {
  tenantId?: string;
}

@Injectable()
export class ServiceTokenGuard implements CanActivate {
  constructor(
    private readonly keys: Keys,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<ServiceRequest>();
    const token = /^Bearer (\S+)$/.exec(req.header('authorization') ?? '')?.[1];
    if (!token) throw ApiError.unauthorized();

    let payload;
    try {
      ({ payload } = await jwtVerify(token, this.keys.jwks, {
        algorithms: ['RS256'],
        issuer: 'virtue-auth',
        audience: AUDIENCE,
        typ: 'svc+jwt',
        clockTolerance: 30,
        requiredClaims: ['exp'],
      }));
    } catch {
      throw ApiError.unauthorized();
    }
    if (payload.token_use !== 'service') throw ApiError.unauthorized();
    const required = this.reflector.getAllAndOverride<string | undefined>(SCOPE, [context.getHandler(), context.getClass()]);
    const scopes = typeof payload.scope === 'string' ? payload.scope.split(' ') : [];
    if (!required || !scopes.includes(required)) throw ApiError.forbidden();

    const tenant = req.header('x-virtue-tenant-id');
    if (!tenant || !UUID.test(tenant)) throw ApiError.badRequest(['X-Virtue-Tenant-Id']);
    req.tenantId = tenant.toLowerCase();
    setContextTenant(req.tenantId);
    return true;
  }
}

/** A C21 service token for this service carrying `scope`. */
export function RequiresServiceScope(scope: string): MethodDecorator & ClassDecorator {
  return applyDecorators(SetMetadata(SCOPE, scope), UseGuards(ServiceTokenGuard));
}
