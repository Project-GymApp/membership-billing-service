import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SignJWT, exportJWK, exportPKCS8, generateKeyPair, jwtVerify, type KeyLike } from 'jose';

/** The five codes this service checks. */
export const ALL_PERMS = ['memberships.read', 'memberships.write', 'sales.write', 'payments.read', 'payment_methods.write'];

/**
 * A stand-in for Auth: its key set, the two kinds of token it issues -
 * service tokens and staff sessions - and its token endpoint, which
 * verifies this service's `private_key_jwt` assertion against the key pair
 * written to `keyFile`. `tokenEndpointDown` makes the endpoint
 * answer 503; `issued` counts tokens handed out, per audience.
 */
export class TestIssuer {
  tokenEndpointDown = false;
  readonly issued = new Map<string, number>();

  private constructor(
    private readonly key: KeyLike,
    private readonly server: Server,
    readonly jwksUrl: string,
    readonly tokenUrl: string,
    readonly keyFile: string,
    private readonly clientKey: KeyLike,
  ) {}

  static async start(): Promise<TestIssuer> {
    const { privateKey, publicKey } = await generateKeyPair('RS256', { modulusLength: 2048 });
    const client = await generateKeyPair('RS256', { modulusLength: 2048, extractable: true });
    const keyFile = join(mkdtempSync(join(tmpdir(), 'billing-key-')), 'billing.pem');
    writeFileSync(keyFile, await exportPKCS8(client.privateKey));
    const jwk = { ...(await exportJWK(publicKey)), kid: 'test-1', alg: 'RS256', use: 'sig' };

    // Set once the server is listening; the handler only runs after that.
    const ref: { issuer?: TestIssuer } = {};
    const server = createServer((req, res) => {
      if (req.method === 'POST' && req.url === '/oauth/token') {
        let body = '';
        req.on('data', (c) => (body += c));
        req.on('end', () => void ref.issuer!.answerToken(new URLSearchParams(body), res));
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ keys: [jwk] }));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    const base = `http://127.0.0.1:${port}`;
    ref.issuer = new TestIssuer(privateKey, server, `${base}/jwks.json`, `${base}/oauth/token`, keyFile, client.publicKey);
    return ref.issuer;
  }

  private async answerToken(form: URLSearchParams, res: import('node:http').ServerResponse): Promise<void> {
    if (this.tokenEndpointDown) return void res.writeHead(503).end();
    try {
      await jwtVerify(form.get('client_assertion') ?? '', this.clientKey, {
        issuer: 'billing', subject: 'billing', audience: this.tokenUrl, requiredClaims: ['jti', 'iat', 'exp'],
      });
    } catch {
      return void res.writeHead(401, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'invalid_client' }));
    }
    const audience = form.get('audience') ?? '';
    const scope = { people: 'people:person-summary', organization: 'organization:tenant-identity organization:branches-list', catalog: 'catalog:purchasable-terms catalog:branch-plans' }[audience];
    if (!scope) return void res.writeHead(403, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'invalid_scope' }));
    this.issued.set(audience, (this.issued.get(audience) ?? 0) + 1);
    const token = await this.service({ aud: audience, scope, sub: 'billing' });
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ access_token: token, token_type: 'Bearer', expires_in: 300, scope }));
  }

  /** A service token as Auth issues it; every field overridable to build a wrong one. Defaults: Reporting calling this service. */
  service(opts: { aud?: string; scope?: string; expiresIn?: number; typ?: string; tokenUse?: string; sub?: string } = {}): Promise<string> {
    const now = Math.floor(Date.now() / 1000);
    const exp = now + (opts.expiresIn ?? 300);
    return new SignJWT({
      scope: opts.scope ?? 'billing:client-memberships billing:expiring-memberships billing:payments',
      token_use: opts.tokenUse ?? 'service',
    })
      .setProtectedHeader({ alg: 'RS256', typ: opts.typ ?? 'svc+jwt', kid: 'test-1' })
      .setIssuer('virtue-auth')
      .setSubject(opts.sub ?? 'reporting')
      .setAudience(opts.aud ?? 'billing')
      .setIssuedAt(Math.min(now, exp - 1))
      .setExpirationTime(exp)
      .setJti(randomUUID())
      .sign(this.key);
  }

  /** A client session (013): `client`, and no staff, perms, audience or token_use. */
  clientSession(tenantId: string, clientId: string): Promise<string> {
    return new SignJWT({ tenant: tenantId, client: clientId })
      .setProtectedHeader({ alg: 'RS256', typ: 'JWT', kid: 'test-1' })
      .setIssuer('virtue-auth')
      .setSubject(randomUUID())
      .setIssuedAt()
      .setExpirationTime('10m')
      .sign(this.key);
  }

  /** A staff session: no audience, no scope, no token_use. */
  session(tenantId: string, perms: string[] = ALL_PERMS, staffId: string = randomUUID()): Promise<string> {
    return new SignJWT({ tenant: tenantId, staff: staffId, perms })
      .setProtectedHeader({ alg: 'RS256', typ: 'JWT', kid: 'test-1' })
      .setIssuer('virtue-auth')
      .setSubject(randomUUID())
      .setIssuedAt()
      .setExpirationTime('10m')
      .sign(this.key);
  }

  /** An operator's token (015), as the console gets it from Auth. No route of this service takes one. */
  operatorToken(): Promise<string> {
    return new SignJWT({ token_use: 'operator', sid: randomUUID() })
      .setProtectedHeader({ alg: 'RS256', typ: 'op+jwt', kid: 'test-1' })
      .setIssuer('virtue-auth')
      .setAudience('virtue-console')
      .setSubject(randomUUID())
      .setIssuedAt()
      .setExpirationTime('45s')
      .setJti(randomUUID())
      .sign(this.key);
  }

  stop(): Promise<void> {
    return new Promise((resolve) => {
      this.server.closeAllConnections();
      this.server.close(() => resolve());
    });
  }
}
