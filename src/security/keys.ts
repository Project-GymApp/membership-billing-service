import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createRemoteJWKSet } from 'jose';
import type { AppConfig } from '../config/app-config';

/**
 * Auth's published key set (C13), fetched and cached. Staff sessions and
 * service tokens are both verified against it locally - this service never
 * calls Auth to authorize a request (001 FR-223).
 */
@Injectable()
export class Keys {
  readonly jwks: ReturnType<typeof createRemoteJWKSet>;

  constructor(config: ConfigService<AppConfig, true>) {
    this.jwks = createRemoteJWKSet(new URL(config.get('AUTH_JWKS_URL', { infer: true })), { cacheMaxAge: 300_000 });
  }
}
