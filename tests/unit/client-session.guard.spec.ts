import { randomUUID } from 'node:crypto';
import type { ExecutionContext } from '@nestjs/common';
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair, type KeyLike } from 'jose';
import { ClientSessionGuard } from '../../src/common/guards/client-session.guard';
import type { Keys } from '../../src/security/keys.service';

/** 013 R-903: only a client session passes; a staff session, a service token or a mixed token is 401. */
describe('ClientSessionGuard', () => {
  let key: KeyLike;
  let guard: ClientSessionGuard;
  const tenant = randomUUID();
  const client = randomUUID();

  beforeAll(async () => {
    const pair = await generateKeyPair('RS256');
    key = pair.privateKey;
    const jwks = createLocalJWKSet({ keys: [{ ...(await exportJWK(pair.publicKey)), kid: 'k', alg: 'RS256' }] });
    guard = new ClientSessionGuard({ jwks } as unknown as Keys);
  });

  const sign = (claims: Record<string, unknown>) =>
    new SignJWT(claims).setProtectedHeader({ alg: 'RS256', kid: 'k' }).setIssuer('virtue-auth').setIssuedAt().setExpirationTime('10m').sign(key);

  const run = (token: string) => {
    const req = { header: (name: string) => (name === 'authorization' ? `Bearer ${token}` : undefined) } as Record<string, unknown>;
    const context = { switchToHttp: () => ({ getRequest: () => req }) } as unknown as ExecutionContext;
    return guard.canActivate(context).then(() => req.client);
  };

  it('a client session passes, naming its gym and client', async () => {
    await expect(run(await sign({ tenant, client }))).resolves.toEqual({ tenantId: tenant, clientId: client });
  });

  it.each([
    ['a staff session', { tenant, staff: randomUUID(), perms: [] }],
    ['a token naming both a client and staff', { tenant, client, staff: randomUUID() }],
    ['a client token carrying perms', { tenant, client, perms: ['payments.read'] }],
    ['a service token', { tenant, client, token_use: 'service' }],
    ['no client', { tenant }],
    ['a client that is not a UUID', { tenant, client: 'me' }],
  ])('%s is refused', async (_case, claims) => {
    await expect(run(await sign(claims))).rejects.toMatchObject({ status: 401 });
  });
});
