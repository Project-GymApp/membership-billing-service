import { randomUUID } from 'node:crypto';
import { asOwner, outbox } from '../support/db';
import { Gym } from '../support/gym';
import { RunningService } from '../support/service';

/** US3, FR-015-FR-020, Clarification Q1. */
describe('renewals', () => {
  let service: RunningService;
  beforeAll(async () => (service = await RunningService.start()));
  afterAll(() => service.stop());

  /** Moves a membership's end into the past, as if its month had run out (not yet swept). */
  const runOut = (membershipId: string) =>
    asOwner(`UPDATE memberships SET starts_at = now() - interval '31 days', ends_at = now() - interval '1 second' WHERE id = $1`, [membershipId]);
  const end = async (gym: Gym, membershipId: string) => {
    const m = await gym.call('GET', `/api/v1/memberships/${membershipId}`);
    return gym.call('POST', `/api/v1/memberships/${membershipId}/end`, {}, { 'If-Match': m.etag! });
  };
  const renewal = (gym: Gym, clientId: string, extra: Record<string, unknown>) => ({ clientId, branchId: gym.branchId, planId: gym.planId, ...extra });

  it('renewed and paid now, with no active membership: a new membership, one paid renewal charge, no fee', async () => {
    const gym = await Gym.ready(service);
    const sold = await gym.enrolled();
    await end(gym, sold.membershipId);
    const res = await gym.renew(renewal(gym, sold.clientId, { code: 'ESTUDIANTES', payNow: { paymentMethodId: gym.methodId, amount: 96000 } }));
    expect(res.status).toBe(201);
    const m = (await gym.call('GET', `/api/v1/memberships/${res.body.membershipId}`)).body;
    expect(m).toMatchObject({ origin: 'RENEWAL', previousMembershipId: sold.membershipId, finalPrice: 96000, status: 'ACTIVE' });
    const [charge] = await asOwner<{ origin: string; status: string; amount: string; terms: unknown }>(
      'SELECT origin, status, amount, terms FROM charges WHERE id = $1', [res.body.chargeId]);
    expect(charge).toMatchObject({ origin: 'RENEWAL', status: 'PAID', amount: '96000.00' });
    expect(charge.terms).toMatchObject({ terms: { planId: gym.planId }, finalCents: 9_600_000 });
    expect(await asOwner('SELECT 1 FROM enrollments WHERE client_id = $1', [sold.clientId])).toHaveLength(1);
    const types = (await outbox(gym.tenantId)).map((e) => e.eventType).slice(-4).sort();
    expect(types).toEqual(['billing.charge.created', 'billing.charge.settled', 'billing.membership.renewed', 'billing.payment.registered']);
    const renewed = (await outbox(gym.tenantId)).find((e) => e.eventType === 'billing.membership.renewed')!;
    expect(renewed.payload).toMatchObject({ membershipId: res.body.membershipId, previousMembershipId: sold.membershipId, clientId: sold.clientId, finalPrice: 96000 });
  });

  it('on account: one pending charge holding the terms, due when the current membership ends; nothing else changes', async () => {
    const gym = await Gym.ready(service);
    const sold = await gym.enrolled();
    const current = (await gym.call('GET', `/api/v1/memberships/${sold.membershipId}`)).body;
    const res = await gym.renew(renewal(gym, sold.clientId, { onAccount: {} }));
    expect(res.status).toBe(201);
    expect(res.body.dueAt).toBe(current.endsAt);
    const [charge] = await asOwner<{ status: string; amount: string; membership_id: string | null }>(
      'SELECT status, amount, membership_id FROM charges WHERE id = $1', [res.body.chargeId]);
    expect(charge).toEqual({ status: 'PENDING', amount: '120000.00', membership_id: null });
    expect(await asOwner('SELECT 1 FROM memberships WHERE client_id = $1', [sold.clientId])).toHaveLength(1);
    expect((await gym.call('GET', `/api/v1/memberships/${sold.membershipId}`)).body).toEqual(current);
    const last = (await outbox(gym.tenantId)).pop()!;
    expect(last).toMatchObject({ eventType: 'billing.charge.created', payload: { origin: 'RENEWAL', dueAt: current.endsAt, amount: 120000 } });
  });

  it('a due date can be chosen; with no membership it defaults to now', async () => {
    const gym = await Gym.ready(service);
    const sold = await gym.enrolled();
    await end(gym, sold.membershipId);
    const before = Date.now();
    const res = await gym.renew(renewal(gym, sold.clientId, { onAccount: {} }));
    expect(Date.parse(res.body.dueAt)).toBeGreaterThanOrEqual(before - 1000);
    const chosen = await (async () => {
      const g2 = await Gym.ready(service);
      const s2 = await g2.enrolled();
      return g2.renew(renewal(g2, s2.clientId, { onAccount: { dueAt: '2030-01-15T05:00:00.000Z' } }));
    })();
    expect(chosen.body.dueAt).toBe('2030-01-15T05:00:00.000Z');
  });

  it('refuses a second renewal on account while one is outstanding (FR-019)', async () => {
    const gym = await Gym.ready(service);
    const sold = await gym.enrolled();
    expect((await gym.renew(renewal(gym, sold.clientId, { onAccount: {} }))).status).toBe(201);
    const again = await gym.renew(renewal(gym, sold.clientId, { onAccount: {} }));
    expect([again.status, again.body.type]).toEqual([409, expect.stringMatching(/renewal-pending$/)]);
  });

  it('refuses a client with no enrollment, an inactive client, and an ambiguous request', async () => {
    const gym = await Gym.ready(service);
    const notEnrolled = await gym.renew(renewal(gym, gym.client(), { onAccount: {} }));
    expect([notEnrolled.status, notEnrolled.body.type]).toEqual([409, expect.stringMatching(/not-enrolled$/)]);
    const inactive = await gym.renew(renewal(gym, gym.client('INACTIVE'), { onAccount: {} }));
    expect([inactive.status, inactive.body.type]).toEqual([422, expect.stringMatching(/client-not-active$/)]);
    const both = await gym.renew(renewal(gym, gym.client(), { onAccount: {}, payNow: { paymentMethodId: gym.methodId, amount: 1 } }));
    expect(both.status).toBe(400);
    const neither = await gym.renew(renewal(gym, gym.client(), {}));
    expect(neither.status).toBe(400);
  });

  it('a renewal paid now on account of an amount nobody saw is refused', async () => {
    const gym = await Gym.ready(service);
    const sold = await gym.enrolled();
    await end(gym, sold.membershipId);
    const res = await gym.renew(renewal(gym, sold.clientId, { payNow: { paymentMethodId: gym.methodId, amount: 170000 } }));
    expect([res.status, res.body.type, res.body.figures?.total]).toEqual([409, expect.stringMatching(/amount-changed$/), 120000]);
  });

  describe('Clarification Q1: paid only once the current membership is over', () => {
    it('refuses paying now while the membership is active, with when it ends, recording nothing', async () => {
      const gym = await Gym.ready(service);
      const sold = await gym.enrolled();
      const m = (await gym.call('GET', `/api/v1/memberships/${sold.membershipId}`)).body;
      const res = await gym.renew(renewal(gym, sold.clientId, { payNow: { paymentMethodId: gym.methodId, amount: 120000 } }));
      expect([res.status, res.body.type, res.body.endsAt]).toEqual([409, expect.stringMatching(/membership-still-active$/), m.endsAt]);
      expect(await asOwner('SELECT 1 FROM charges WHERE client_id = $1 AND origin = $2', [sold.clientId, 'RENEWAL'])).toHaveLength(0);
    });

    it('refuses paying a pending renewal while the membership is active', async () => {
      const gym = await Gym.ready(service);
      const sold = await gym.enrolled();
      const charge = await gym.renew(renewal(gym, sold.clientId, { onAccount: {} }));
      const res = await gym.pay({ clientId: sold.clientId, chargeIds: [charge.body.chargeId], paymentMethodId: gym.methodId, amount: 120000 });
      expect([res.status, res.body.type]).toEqual([409, expect.stringMatching(/membership-still-active$/)]);
      expect((await asOwner<{ status: string }>('SELECT status FROM charges WHERE id = $1', [charge.body.chargeId]))[0].status).toBe('PENDING');
    });

    it('expires a membership past its end at the sale itself, then renews', async () => {
      const gym = await Gym.ready(service);
      const sold = await gym.enrolled();
      await runOut(sold.membershipId);
      const res = await gym.renew(renewal(gym, sold.clientId, { payNow: { paymentMethodId: gym.methodId, amount: 120000 } }));
      expect(res.status).toBe(201);
      expect((await gym.call('GET', `/api/v1/memberships/${sold.membershipId}`)).body.status).toBe('EXPIRED');
      const expired = (await outbox(gym.tenantId)).filter((e) => e.eventType === 'billing.membership.expired');
      expect(expired).toHaveLength(1);
      expect(expired[0]).toMatchObject({ actorType: 'SYSTEM', actorStaffId: null, payload: { membershipId: sold.membershipId } });
      expect(await asOwner('SELECT 1 FROM expiry_schedule WHERE membership_id = $1 AND done_at IS NULL', [sold.membershipId])).toHaveLength(0);
    });
  });

  it('requires an Idempotency-Key; a repeated key renews once', async () => {
    const gym = await Gym.ready(service);
    const sold = await gym.enrolled();
    const body = renewal(gym, sold.clientId, { onAccount: {} });
    expect((await gym.call('POST', '/api/v1/renewals', body)).status).toBe(400);
    const key = randomUUID();
    const [a, b] = await Promise.all([gym.renew(body, key), gym.renew(body, key)]);
    expect([a.status, b.status]).toEqual([201, 201]);
    expect(a.body).toEqual(b.body);
    expect(await asOwner(`SELECT 1 FROM charges WHERE client_id = $1 AND status = 'PENDING'`, [sold.clientId])).toHaveLength(1);
  });
});
