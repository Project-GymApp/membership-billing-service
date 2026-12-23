import { randomUUID } from 'node:crypto';
import { Gym } from '../support/gym';
import { PaymentPart, Portal, age, slug } from '../support/portal';
import { RunningService } from '../support/service';

describe('the desk starts from the client\'s order (017 US4)', () => {
  let service: RunningService;
  beforeAll(async () => (service = await RunningService.start()));
  afterAll(() => service.stop());

  const quote = (gym: Gym, clientId: string, orderId: string, extra: Record<string, unknown> = {}) =>
    gym.call('POST', '/api/v1/quotes', { kind: 'ENROLLMENT', clientId, orderId, ...extra });
  const enroll = (gym: Gym, quoteId: string, amount: number) =>
    gym.call('POST', '/api/v1/enrollments', { quoteId, paymentMethodId: gym.methodId, amount }, { 'Idempotency-Key': randomUUID() });

  it('reads the open orders of up to 50 clients, with either permission', async () => {
    const gym = await Gym.ready(service);
    const [open, paying, dropped, expired] = await Promise.all(Array.from({ length: 4 }, () => Portal.of(gym)));
    const orderId = await open.ordered();
    await new PaymentPart(gym).announce(await paying.ordered(), 'STARTED');
    await dropped.ordered();
    await dropped.drop();
    await age(await expired.ordered(), 25);
    const ids = [open, paying, dropped, expired].map((p) => p.clientId);
    for (const perms of [['clients.read'], ['sales.write']]) {
      const res = await (await gym.as(perms)).call('GET', `/api/v1/orders?clientIds=${ids.join(',')}`);
      expect(res.status).toBe(200);
      expect(res.body.items).toHaveLength(2);
      expect(res.body.items).toContainEqual({
        orderId, clientId: open.clientId, planId: gym.planId, planName: 'Mensual Full', branchId: gym.branchId,
        total: 170000, currency: 'COP', holdsUntil: expect.any(String), status: 'OPEN',
      });
      expect(res.body.items).toContainEqual(expect.objectContaining({ clientId: paying.clientId, status: 'PAYING' }));
    }
    expect((await (await gym.as(['payments.read'])).call('GET', `/api/v1/orders?clientIds=${ids[0]}`)).status).toBe(403);
    const stranger = await Gym.ready(service);
    expect((await stranger.call('GET', `/api/v1/orders?clientIds=${ids.join(',')}`)).body.items).toEqual([]);
    for (const wrong of ['', 'x', Array.from({ length: 51 }, () => randomUUID()).join(',')]) {
      expect((await gym.call('GET', `/api/v1/orders?clientIds=${wrong}`)).status).toBe(400);
    }
  });

  it('charges what the client saw, though the price and the fee changed since, and closes the order', async () => {
    const gym = await Gym.ready(service);
    const portal = await Portal.of(gym);
    const orderId = await portal.ordered();
    service.deps.plans.get(gym.planId)!.basePrice = 150000;
    service.deps.configure(gym.tenantId, { enrollmentFee: 90000 });
    expect((await gym.call('POST', '/api/v1/quotes/preview', { kind: 'ENROLLMENT', clientId: portal.clientId, orderId })).body).toMatchObject({ total: 170000 });
    const quoted = await quote(gym, portal.clientId, orderId);
    expect([quoted.status, quoted.body.basePrice, quoted.body.enrollmentFee, quoted.body.total]).toEqual([201, 120000, 50000, 170000]);
    const sold = await enroll(gym, quoted.body.quoteId, 170000);
    expect(sold.status).toBe(201);
    expect(await portal.order()).toMatchObject({ orderId, status: 'CLOSED', closeReason: 'SOLD_AT_DESK' });
    expect((await gym.call('GET', `/api/v1/memberships/${sold.body.membershipId}`)).body).toMatchObject({ finalPrice: 120000, soldByStaffId: gym.staffId, online: false });
  });

  it('a sale of any other plan closes the order too, now or on account', async () => {
    const gym = await Gym.ready(service);
    const portal = await Portal.of(gym);
    await portal.ordered();
    const other = gym.plan({ offeredBranchIds: [gym.branchId], basePrice: 1000 });
    expect((await gym.enroll({ clientId: portal.clientId, branchId: gym.branchId, planId: other, paymentMethodId: gym.methodId, amount: 51000 })).status).toBe(201);
    expect((await portal.order()).closeReason).toBe('SOLD_AT_DESK');

    const { active } = (await gym.call('GET', `/api/v1/clients/${portal.clientId}/memberships`)).body;
    await gym.call('POST', `/api/v1/memberships/${active.membershipId}/end`, {}, { 'If-Match': `"${active.version}"` });
    const renewal = await portal.ordered(120000);
    expect((await gym.renew({ clientId: portal.clientId, branchId: gym.branchId, planId: gym.planId, onAccount: {} })).status).toBe(201);
    expect(await portal.order()).toMatchObject({ orderId: renewal, closeReason: 'SOLD_AT_DESK' });
  });

  it('refuses a code, a plan beside the order, an order that is not open, and another client\'s', async () => {
    const gym = await Gym.ready(service);
    const portal = await Portal.of(gym);
    const orderId = await portal.ordered();
    for (const extra of [{ code: 'ESTUDIANTES' }, { planId: gym.planId }, { branchId: gym.branchId }]) {
      expect((await quote(gym, portal.clientId, orderId, extra)).status).toBe(400);
    }
    expect((await gym.call('POST', '/api/v1/quotes', { kind: 'ENROLLMENT', clientId: portal.clientId })).status).toBe(400);
    const notOpen = async (clientId: string, id: string, at = gym) => {
      const res = await quote(at, clientId, id);
      expect([res.status, slug(res)]).toEqual([409, 'order-not-open']);
    };
    await notOpen(gym.client(), orderId);
    await notOpen(portal.clientId, randomUUID());
    const elsewhere = await Gym.ready(service);
    await notOpen(portal.clientId, orderId, elsewhere);
    expect(slug(await quote(gym, portal.clientId, orderId, { kind: 'RENEWAL' }))).toBe('quote-mismatch');
    await new PaymentPart(gym).announce(orderId, 'STARTED');
    await notOpen(portal.clientId, orderId);
    await new PaymentPart(gym).announce(orderId, 'ENDED');
    await portal.drop();
    await notOpen(portal.clientId, orderId);
  });
});
