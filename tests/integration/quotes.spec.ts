import { randomUUID } from 'node:crypto';
import { asOwner } from '../support/db';
import { Gym } from '../support/gym';
import { RunningService } from '../support/service';

/** The figures while choosing (a preview) and the quote recorded on going to charge (FR-045, FR-045a, R-417). */
describe('quotes', () => {
  let service: RunningService;
  beforeAll(async () => (service = await RunningService.start()));
  afterAll(() => service.stop());

  const body = (gym: Gym, clientId: string, extra: Record<string, unknown> = {}) => ({
    kind: 'ENROLLMENT', clientId, branchId: gym.branchId, planId: gym.planId, ...extra,
  });
  const recorded = (gym: Gym) => asOwner('SELECT 1 FROM quotes WHERE tenant_id = $1 UNION ALL SELECT 1 FROM enrollments WHERE tenant_id = $1', [gym.tenantId]);

  it('a preview gives the figures and records nothing', async () => {
    const gym = await Gym.ready(service);
    const clientId = gym.client();
    const q = await gym.call('POST', '/api/v1/quotes/preview', body(gym, clientId, { code: 'estudiantes' }));
    expect(q.status).toBe(200);
    expect(q.body).toMatchObject({ basePrice: 120000, discountAmount: 24000, finalPrice: 96000, enrollmentFee: 50000, total: 146000, currency: 'COP' });
    expect(q.body.promotion).toMatchObject({ code: 'ESTUDIANTES', discountType: 'PERCENTAGE' });
    expect(q.body.quoteId).toBeUndefined();
    const renewal = await gym.call('POST', '/api/v1/quotes/preview', body(gym, clientId, { kind: 'RENEWAL' }));
    expect(renewal.body).toMatchObject({ enrollmentFee: 0, total: 120000 });
    expect(await recorded(gym)).toHaveLength(0);
  });

  it('a preview names the failed check', async () => {
    const gym = await Gym.ready(service);
    const res = await gym.call('POST', '/api/v1/quotes/preview', body(gym, gym.client(), { code: 'NOEXISTE' }));
    expect([res.status, res.body.type]).toEqual([422, expect.stringMatching(/invalid-code$/)]);
  });

  it('a quote records the request, terms, figures and staff, held 30 minutes', async () => {
    const gym = await Gym.ready(service);
    const clientId = gym.client();
    const before = Date.now();
    const q = await gym.call('POST', '/api/v1/quotes', body(gym, clientId, { code: 'estudiantes' }));
    expect(q.status).toBe(201);
    expect(q.body).toMatchObject({
      quoteId: expect.any(String), basePrice: 120000, discountAmount: 24000, finalPrice: 96000, enrollmentFee: 50000,
      total: 146000, currency: 'COP', offeredBranchIds: [gym.branchId],
    });
    const held = new Date(q.body.expiresAt).getTime() - before;
    expect(held).toBeGreaterThan(30 * 60 * 1000 - 5000);
    expect(held).toBeLessThanOrEqual(30 * 60 * 1000 + 5000);

    const [row] = await asOwner('SELECT * FROM quotes WHERE id = $1', [q.body.quoteId]);
    expect(row).toMatchObject({
      tenant_id: gym.tenantId, kind: 'ENROLLMENT', client_id: clientId, branch_id: gym.branchId, plan_id: gym.planId,
      code: 'estudiantes', enrollment_fee: '50000.00', total: '146000.00', currency: 'COP', created_by_staff_id: gym.staffId,
      used_at: null, used_by_id: null,
    });
    expect(row.terms).toMatchObject({ basePrice: 120000, discountAmount: 24000, finalPrice: 96000, terms: { planId: gym.planId, promotion: { code: 'ESTUDIANTES' } } });
    expect(new Date(row.expires_at as string).toISOString()).toBe(q.body.expiresAt);
  });

  it('a quote that fails a check records nothing', async () => {
    const gym = await Gym.ready(service);
    const res = await gym.call('POST', '/api/v1/quotes', body(gym, gym.client('INACTIVE')));
    expect([res.status, res.body.type]).toEqual([422, expect.stringMatching(/client-not-active$/)]);
    expect(await recorded(gym)).toHaveLength(0);
  });

  it('another gym\'s quote reads as an unknown one', async () => {
    const a = await Gym.ready(service);
    const b = await Gym.ready(service);
    const theirs = await b.quote('ENROLLMENT', { clientId: b.client() });
    const sale = (quoteId: string) => a.enroll({ quoteId, paymentMethodId: a.methodId, amount: 170000 });
    const [x, y] = [await sale(theirs.quoteId), await sale(randomUUID())];
    expect([x.status, x.body.type]).toEqual([404, y.body.type]);
    expect(y.status).toBe(404);
  });

  it('needs sales.write', async () => {
    const gym = await Gym.ready(service);
    const reader = await gym.as(['memberships.read']);
    expect((await reader.call('POST', '/api/v1/quotes', body(gym, gym.client()))).status).toBe(403);
    expect((await reader.call('POST', '/api/v1/quotes/preview', body(gym, gym.client()))).status).toBe(403);
  });
});
