import { decodeJwt } from 'jose';
import { Gym } from '../support/gym';
import { RunningService } from '../support/service';

/**
 * What this service sends to People, Organization and Catalog - path,
 * credential, gym - and how it obtains its own service tokens.
 */
describe('outbound calls', () => {
  let service: RunningService;
  beforeAll(async () => (service = await RunningService.start()));
  afterAll(() => service.stop());

  const claims = (auth: string | undefined) => decodeJwt(auth!.replace(/^Bearer /, '')) as Record<string, unknown>;

  it('a quote and the enrollment citing it each call C2, C5, C6 and C8 with the credential and gym each contract takes', async () => {
    const gym = await Gym.ready(service);
    const clientId = gym.client();
    service.deps.seen.length = 0;
    const q = await gym.quote('ENROLLMENT', { clientId, code: 'estudiantes' });
    const atQuote = service.deps.seen.splice(0);
    const sold = await gym.enroll({ quoteId: q.quoteId, paymentMethodId: gym.methodId, amount: 146000 });
    expect(sold.status).toBe(201);
    const atSale = service.deps.seen.splice(0);

    for (const [seen, code] of [[atQuote, 'estudiantes'], [atSale, null]] as const) {
      const c2 = seen.find((s) => s.dependency === 'people')!;
      expect(c2.path).toBe(`/internal/v1/clients/${clientId}/summary`);
      expect(c2.headers['x-virtue-tenant-id']).toBe(gym.tenantId);
      expect(claims(c2.headers.authorization)).toMatchObject({ aud: 'people', sub: 'billing', token_use: 'service', scope: 'people:person-summary' });

      const org = seen.filter((s) => s.dependency === 'organization').map((s) => s.path).sort();
      expect(org).toEqual([`/internal/v1/branches/${gym.branchId}`, '/internal/v1/configuration'].sort());
      for (const s of seen.filter((x) => x.dependency === 'organization')) expect(s.headers.authorization).toBe(`Bearer ${gym.token}`);

      // At the sale, C8 only confirms the plan is still sold there: the price is the quote's.
      const c8 = seen.find((s) => s.dependency === 'catalog')!;
      const url = new URL(c8.path, 'http://x');
      expect(url.pathname).toBe(`/internal/v1/plans/${gym.planId}/purchasable-terms`);
      expect(url.searchParams.get('branchId')).toBe(gym.branchId);
      expect(url.searchParams.get('code')).toBe(code);
      expect(Date.parse(url.searchParams.get('at')!)).toBeGreaterThan(Date.now() - 60_000);
      expect(c8.headers['x-virtue-tenant-id']).toBe(gym.tenantId);
      expect(claims(c8.headers.authorization)).toMatchObject({ aud: 'catalog', sub: 'billing' });

      for (const s of seen) expect(s.headers.traceparent).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/);
    }
  });

  it('a receipt calls C18 with a service token, and C2 for the client and the staff member', async () => {
    const gym = await Gym.ready(service);
    const sold = await gym.enrolled();
    service.deps.seen.length = 0;
    await gym.call('GET', `/api/v1/payments/${sold.paymentId}/receipt`);
    const c18 = service.deps.seen.find((s) => s.dependency === 'organization')!;
    expect(c18.path).toBe(`/internal/v1/tenants/${gym.tenantId}/identity`);
    expect(claims(c18.headers.authorization)).toMatchObject({ aud: 'organization', scope: 'organization:tenant-identity organization:branches-list' });
    expect(service.deps.seen.filter((s) => s.dependency === 'people').map((s) => s.path).sort()).toEqual(
      [`/internal/v1/clients/${sold.clientId}/summary`, `/internal/v1/staff/${gym.staffId}/summary`].sort());
  });

  it('C9 for the sale form, passed through', async () => {
    const gym = await Gym.ready(service);
    const res = await gym.call('GET', `/api/v1/branches/${gym.branchId}/plans`);
    expect(res.body.items).toEqual([{ planId: gym.planId, name: 'Mensual Full', basePrice: 120000, durationValue: 1, durationUnit: 'MONTH' }]);
  });

  it('C9 takes at most 100 a page, as Catalog does: more is refused here, not reported as Catalog down', async () => {
    const gym = await Gym.ready(service);
    expect((await gym.call('GET', `/api/v1/branches/${gym.branchId}/plans?limit=101`)).status).toBe(400);
    expect((await gym.call('GET', `/api/v1/branches/${gym.branchId}/plans?limit=100`)).status).toBe(200);
  });

  it('obtains one token per audience and reuses it; with Auth down keeps using it until it expires', async () => {
    const gym = await Gym.ready(service);
    const before = service.issuer.issued.get('catalog') ?? 0;
    for (let i = 0; i < 3; i++) await gym.enrolled();
    expect((service.issuer.issued.get('catalog') ?? 0) - before).toBe(0);

    service.issuer.tokenEndpointDown = true;
    try {
      expect((await gym.enrolled()).receiptNumber).toBeGreaterThan(0);
    } finally {
      service.issuer.tokenEndpointDown = false;
    }
  });

  it('with Auth down and no token yet, a sale fails closed with 503', async () => {
    const fresh = await RunningService.start();
    try {
      const gym = await Gym.ready(fresh);
      fresh.issuer.tokenEndpointDown = true;
      const res = await gym.enroll({ clientId: gym.client(), branchId: gym.branchId, planId: gym.planId, paymentMethodId: gym.methodId, amount: 170000 });
      expect([res.status, res.body.type]).toEqual([503, expect.stringMatching(/dependency-unavailable$/)]);
    } finally {
      // Shares this process's pool with `service`: stop its listeners and clients only at the end of the file.
      fresh.issuer.tokenEndpointDown = false;
      stopLater.push(fresh);
    }
  });

  const stopLater: RunningService[] = [];
  afterAll(async () => {
    for (const s of stopLater) await s.stop();
  });
});
