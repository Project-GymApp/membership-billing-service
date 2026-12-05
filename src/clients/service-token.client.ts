import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { HttpService } from '@nestjs/axios';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { type KeyLike, SignJWT, importPKCS8 } from 'jose';
import { firstValueFrom } from 'rxjs';
import { ApiError } from '../common/errors/api-error';
import type { AppConfig } from '../config/app-config';
import { Logger, errorCode } from '../observability/logging';
import { Metrics } from '../observability/metrics';
import { parseAs } from '../common/validation/parse-as';
import { ServiceTokenDto } from './dto/service-token.dto';

/**
 * This service's own service tokens: a `private_key_jwt`
 * assertion signed with this service's key proves it is `billing`; Auth
 * answers with a 5-minute token for one audience. One token is cached per
 * audience and renewed a minute before it expires; concurrent callers share
 * one request. While Auth is down the cached token is used until it expires;
 * after that outbound calls fail closed (`503`), exactly as if the callee
 * were down.
 *
 * The private key is read from a file once; it is never logged and never
 * leaves this process.
 */
export const CLIENT_ID = 'billing';
const RENEW_BEFORE_MS = 60_000;
const ASSERTION_LIFETIME_S = 60;

interface Cached {
  readonly token: string;
  readonly expiresAt: number;
}

@Injectable()
export class ServiceTokenClient {
  private key?: Promise<KeyLike>;
  private readonly cache = new Map<string, Cached>();
  private readonly inFlight = new Map<string, Promise<string>>();
  private readonly log = new Logger('service-token');

  constructor(
    private readonly http: HttpService,
    private readonly config: ConfigService<AppConfig, true>,
    private readonly metrics: Metrics,
  ) {}

  /** A bearer token for `audience`, from cache when it has over a minute left. */
  async token(audience: string, now = Date.now()): Promise<string> {
    const cached = this.cache.get(audience);
    if (cached && cached.expiresAt - RENEW_BEFORE_MS > now) return cached.token;
    let pending = this.inFlight.get(audience);
    if (!pending) {
      pending = this.obtain(audience, cached, now).finally(() => this.inFlight.delete(audience));
      this.inFlight.set(audience, pending);
    }
    return pending;
  }

  private async obtain(audience: string, cached: Cached | undefined, now: number): Promise<string> {
    try {
      const form = new URLSearchParams({
        grant_type: 'client_credentials',
        client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer',
        client_assertion: await this.assertion(),
        audience,
      });
      const res = await firstValueFrom(
        this.http.post(this.config.get('AUTH_TOKEN_URL', { infer: true }), form, {
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          validateStatus: () => true,
          signal: AbortSignal.timeout(this.config.get('DEPENDENCY_TIMEOUT_MS', { infer: true })),
        }),
      );
      if (res.status < 200 || res.status >= 300) throw new Error(`token endpoint answered ${res.status}`);
      // An answer that cannot be read is Auth failing.
      const body = parseAs(ServiceTokenDto, res.data);
      this.metrics.call('auth', 'ok');
      this.cache.set(audience, { token: body.access_token, expiresAt: now + body.expires_in * 1000 });
      return body.access_token;
    } catch (err) {
      this.metrics.call('auth', 'unavailable');
      this.log.warn('no service token from Auth', { detail: `${audience}: ${errorCode(err)}` });
      // Still valid, though due for renewal: keep using it.
      if (cached && cached.expiresAt > now) return cached.token;
      throw ApiError.dependencyUnavailable();
    }
  }

  private async assertion(): Promise<string> {
    this.key ??= importPKCS8(readFileSync(this.config.get('BILLING_SERVICE_KEY_FILE', { infer: true }), 'utf8'), 'RS256');
    const now = Math.floor(Date.now() / 1000);
    return new SignJWT({})
      .setProtectedHeader({ alg: 'RS256', kid: this.config.get('BILLING_SERVICE_KEY_ID', { infer: true }) })
      .setIssuer(CLIENT_ID)
      .setSubject(CLIENT_ID)
      .setAudience(this.config.get('AUTH_TOKEN_URL', { infer: true }))
      .setIssuedAt(now)
      .setExpirationTime(now + ASSERTION_LIFETIME_S)
      .setJti(randomUUID())
      .sign(await this.key);
  }
}
