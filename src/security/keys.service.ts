import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createRemoteJWKSet } from 'jose';
import type { AppConfig } from '../config/app-config';

@Injectable()
export class Keys {
  readonly jwks: ReturnType<typeof createRemoteJWKSet>;

  constructor(config: ConfigService<AppConfig, true>) {
    this.jwks = createRemoteJWKSet(new URL(config.get('AUTH_JWKS_URL', { infer: true })), { cacheMaxAge: 300_000 });
  }
}
