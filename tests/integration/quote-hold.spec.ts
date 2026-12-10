import { randomUUID } from 'node:crypto';
import { asOwner } from '../support/db';
import { Gym } from '../support/gym';
import { RunningService } from '../support/service';

/**
 * A sale records the figures of the quote it cites, for 30 minutes, once
 * (Clarification Q3: FR-046, FR-047, R-417).
 */
describe('a quote holds its figures', () => {
  let service: RunningService;
  beforeAll(async () => (service = await RunningService.start()));
  afterAll(() => service.stop());

  /** After the quote: the plan costs more, ESTUDIANTES has ended, the fee went up. */
  const changeEverything = (gym: Gym) => {
    const plan = service.deps.plans.get(gym.planId)!;
    plan.basePrice = 150000;
    plan.promotions.delete('ESTUDIANTES');
    service.deps.configure(gym.tenantId, { enrollmentFee: 60000 });
  };
  const end = async (gym: Gym, membershipId: string) => {
    const m = await gym.call('GET', `/api/v1/memberships/${membershipId}`);
    await gym.call('POST', `/api/v1/memberships/${membershipId}/end`, {}, { 'If-Match': m.etag! });
  };
  const expire = (quoteId: string) =>
    asOwner(`UPDATE quotes SET created_at = created_at - interval '31 minutes', expires_at = expires_at - interval '31 minutes' WHERE id = $1`, [quoteId]);
  const enroll = (gym: Gym, quoteId: string, amount: number, key?: string) => gym.enroll({ quoteId, paymentMethodId: gym.methodId, amount }, key);
  const payNow = (gym: Gym, quoteId: string, amount: number) => gym.renew({ quoteId, payNow: { paymentMethodId: gym.methodId, amount } });
  const quoteRow = async (quoteId: string) => (await asOwner<{ used_at: Date | null; used_by_id: string | null }>('SELECT used_at, used_by_id FROM quotes WHERE id = $1', [quoteId]))[0];
  const nothingSold = async (gym: Gym, quoteId: string) => {
    const sold = await asOwner(`SELECT 1 FROM enrollments WHERE tenant_id = $1 UNION ALL SELECT 1 FROM charges WHERE tenant_id = $1 AND origin = 'RENEWAL'`, [gym.tenantId]);
    return { sold: sold.length, used: (await quoteRow(quoteId)).used_at };
  };

  describe('price, promotion and fee changed after the quote', () => {
    it('the enrollment records the quoted figures and uses the quote', async () => {
      const gym = await Gym.ready(service);
      const clientId = gym.client();
      const q = await gym.quote('ENROLLMENT', { clientId, code: 'ESTUDIANTES' });
      changeEverything(gym);
      const res = await enroll(gym, q.quoteId, 146000);
      expect(res.status).toBe(201);
      const view = (await gym.call('GET', `/api/v1/memberships/${res.body.membershipId}`)).body;
      expect(view).toMatchObject({ finalPrice: 96000, discountAmount: 24000, plan: { basePrice: 120000 }, promotion: { code: 'ESTUDIANTES' } });
      const [enrollment] = await asOwner('SELECT enrollment_fee FROM enrollments WHERE id = $1', [res.body.enrollmentId]);
      expect(enrollment.enrollment_fee).toBe('50000.00');
      const [payment] = await asOwner('SELECT amount FROM payments WHERE id = $1', [res.body.paymentId]);
      expect(payment.amount).toBe('146000.00');
      expect(await quoteRow(q.quoteId)).toEqual({ used_at: expect.any(Date), used_by_id: res.body.enrollmentId });
    });

    it('a renewal paid now records the quoted figures', async () => {
      const gym = await Gym.ready(service);
      const sold = await gym.enrolled();
      await end(gym, sold.membershipId);
      const q = await gym.quote('RENEWAL', { clientId: sold.clientId, code: 'ESTUDIANTES' });
      changeEverything(gym);
      const res = await payNow(gym, q.quoteId, 96000);
      expect(res.status).toBe(201);
      const view = (await gym.call('GET', `/api/v1/memberships/${res.body.membershipId}`)).body;
      expect(view).toMatchObject({ finalPrice: 96000, plan: { basePrice: 120000 }, promotion: { code: 'ESTUDIANTES' } });
      const [charge] = await asOwner('SELECT amount FROM charges WHERE id = $1', [res.body.chargeId]);
      expect(charge.amount).toBe('96000.00');
      expect((await quoteRow(q.quoteId)).used_by_id).toBe(res.body.chargeId);
    });

    it('a renewal on account holds the quoted terms, and paying it later uses them', async () => {
      const gym = await Gym.ready(service);
      const sold = await gym.enrolled();
      const q = await gym.quote('RENEWAL', { clientId: sold.clientId, code: 'ESTUDIANTES' });
      changeEverything(gym);
      const res = await gym.renew({ quoteId: q.quoteId, onAccount: {} });
      expect(res.status).toBe(201);
      const [charge] = await asOwner<{ amount: string; terms: { finalCents: number; terms: { basePrice: number } } }>('SELECT amount, terms FROM charges WHERE id = $1', [res.body.chargeId]);
      expect(charge.amount).toBe('96000.00');
      expect(charge.terms).toMatchObject({ finalCents: 9600000, terms: { basePrice: 120000 } });
      expect((await quoteRow(q.quoteId)).used_by_id).toBe(res.body.chargeId);
    });
  });

  describe('refused, with nothing recorded and the quote left unused', () => {
    it('an expired quote', async () => {
      const gym = await Gym.ready(service);
      const q = await gym.quote('ENROLLMENT', { clientId: gym.client() });
      await expire(q.quoteId);
      const res = await enroll(gym, q.quoteId, 170000);
      expect([res.status, res.body.type]).toEqual([409, expect.stringMatching(/quote-expired$/)]);
      expect(await nothingSold(gym, q.quoteId)).toEqual({ sold: 0, used: null });
    });

    it('a quote of the other kind', async () => {
      const gym = await Gym.ready(service);
      const sold = await gym.enrolled();
      const renewalQuote = await gym.quote('RENEWAL', { clientId: gym.client() });
      const enrollmentQuote = await gym.quote('ENROLLMENT', { clientId: sold.clientId });
      const a = await enroll(gym, renewalQuote.quoteId, 120000);
      const b = await gym.renew({ quoteId: enrollmentQuote.quoteId, onAccount: {} });
      expect([a.status, a.body.type, b.status, b.body.type]).toEqual([
        422, expect.stringMatching(/quote-mismatch$/), 422, expect.stringMatching(/quote-mismatch$/),
      ]);
      expect((await quoteRow(renewalQuote.quoteId)).used_at).toBeNull();
      expect((await quoteRow(enrollmentQuote.quoteId)).used_at).toBeNull();
      expect(await asOwner(`SELECT 1 FROM charges WHERE client_id = $1 AND origin = 'RENEWAL'`, [sold.clientId])).toHaveLength(0);
    });

    it('an amount other than its total', async () => {
      const gym = await Gym.ready(service);
      const q = await gym.quote('ENROLLMENT', { clientId: gym.client() });
      const res = await enroll(gym, q.quoteId, 140000);
      expect([res.status, res.body.type]).toEqual([422, expect.stringMatching(/amount-mismatch$/)]);
      expect(await nothingSold(gym, q.quoteId)).toEqual({ sold: 0, used: null });
    });

    it.each([
      ['the plan archived', (g: Gym) => { service.deps.plans.get(g.planId)!.archived = true; }, 409, 'plan-archived'],
      ['the plan no longer offered there', (g: Gym) => { service.deps.plans.get(g.planId)!.offeredBranchIds = [g.branch()]; }, 409, 'not-offered-here'],
      ['the branch closed', (g: Gym) => { service.deps.branches.get(g.branchId)!.status = 'INACTIVE'; }, 422, 'branch-not-active'],
      ['the client deactivated', (_g: Gym, clientId: string) => { service.deps.clients.get(clientId)!.status = 'INACTIVE'; }, 422, 'client-not-active'],
    ])('%s after the quote', async (_what, change, status, slug) => {
      const gym = await Gym.ready(service);
      const clientId = gym.client();
      const q = await gym.quote('ENROLLMENT', { clientId });
      change(gym, clientId);
      const res = await enroll(gym, q.quoteId, 170000);
      expect([res.status, res.body.type]).toEqual([status, expect.stringMatching(new RegExp(`${slug}$`))]);
      expect(await nothingSold(gym, q.quoteId)).toEqual({ sold: 0, used: null });
    });
  });

  describe('one quote, one sale (FR-047)', () => {
    it('a used quote is refused under a new key; the same key returns the first answer', async () => {
      const gym = await Gym.ready(service);
      const q = await gym.quote('ENROLLMENT', { clientId: gym.client() });
      const key = randomUUID();
      const first = await enroll(gym, q.quoteId, 170000, key);
      expect(first.status).toBe(201);
      expect(await enroll(gym, q.quoteId, 170000, key)).toMatchObject({ status: 201, body: first.body });
      const again = await enroll(gym, q.quoteId, 170000);
      expect([again.status, again.body.type]).toEqual([409, expect.stringMatching(/quote-used$/)]);
    });

    it('a used renewal quote is refused', async () => {
      const gym = await Gym.ready(service);
      const sold = await gym.enrolled();
      const q = await gym.quote('RENEWAL', { clientId: sold.clientId });
      expect((await gym.renew({ quoteId: q.quoteId, onAccount: {} })).status).toBe(201);
      await gym.call('POST', `/api/v1/charges/${(await quoteRow(q.quoteId)).used_by_id}/void`, { reason: 'se arrepintió' });
      const again = await gym.renew({ quoteId: q.quoteId, onAccount: {} });
      expect([again.status, again.body.type]).toEqual([409, expect.stringMatching(/quote-used$/)]);
    });

    it('two sales racing on one quote give one 201', async () => {
      const gym = await Gym.ready(service);
      const q = await gym.quote('ENROLLMENT', { clientId: gym.client() });
      const results = await Promise.all([1, 2, 3].map(() => enroll(gym, q.quoteId, 170000)));
      expect(results.map((r) => r.status).sort()).toEqual([201, 409, 409]);
      expect(results.filter((r) => r.status === 409).every((r) => /quote-used$/.test(r.body.type))).toBe(true);
      expect(await asOwner('SELECT 1 FROM enrollments WHERE tenant_id = $1', [gym.tenantId])).toHaveLength(1);
    });
  });
});
