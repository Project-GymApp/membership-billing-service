import { randomUUID } from 'node:crypto';
import { asOwner } from '../support/db';
import { Gym } from '../support/gym';
import { PaymentPart, Portal, age, slug } from '../support/portal';
import { RunningService } from '../support/service';

describe('a client\'s order (017 US2)', () => {
  let service: RunningService;
  beforeAll(async () => (service = await RunningService.start()));
  afterAll(() => service.stop());

  const ended = async (gym: Gym, membershipId: string) => {
    const m = await gym.call('GET', `/api/v1/memberships/${membershipId}`);
    await gym.call('POST', `/api/v1/memberships/${membershipId}/end`, {}, { 'If-Match': m.etag! });
  };
  const open = (gym: Gym) => asOwner<{ id: string }>("SELECT id FROM orders WHERE tenant_id = $1 AND state = 'OPEN'", [gym.tenantId]);

  it('someone never enrolled is enrolling, with the fee; someone who was is renewing, without it', async () => {
    const gym = await Gym.ready(service);
    const portal = await Portal.of(gym);
    const first = await portal.figures();
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({
      kind: 'ENROLLMENT', planName: 'Mensual Full', durationValue: 1, durationUnit: 'MONTH', basePrice: 120000, enrollmentFee: 50000, total: 170000, currency: 'COP',
    });
    expect(Date.parse(first.body.endsAt)).toBeGreaterThan(Date.parse(first.body.startsAt));

    const sold = await gym.enrolled();
    await ended(gym, sold.membershipId);
    const again = await Portal.of(gym, sold.clientId);
    expect((await again.figures()).body).toMatchObject({ kind: 'RENEWAL', basePrice: 120000, enrollmentFee: 0, total: 120000 });
    const order = await again.place(120000);
    expect([order.status, order.body.kind, order.body.enrollmentFee]).toEqual([201, 'RENEWAL', 0]);
  });

  it('refuses an active membership, a pending renewal, and a plan or branch that cannot be bought', async () => {
    const gym = await Gym.ready(service);
    const sold = await gym.enrolled();
    const holder = await Portal.of(gym, sold.clientId);
    for (const res of [await holder.figures(), await holder.place(120000)]) {
      expect([res.status, slug(res), typeof res.body.endsAt]).toEqual([409, 'membership-still-active', 'string']);
    }
    await ended(gym, sold.membershipId);
    await gym.renew({ clientId: sold.clientId, branchId: gym.branchId, planId: gym.planId, onAccount: {} });
    const owing = await holder.figures();
    expect([owing.status, slug(owing)]).toEqual([409, 'renewal-pending']);
    expect(owing.body).toMatchObject({ amount: 120000, currency: 'COP', dueAt: expect.any(String) });

    const other = gym.branch();
    const closed = gym.branch('INACTIVE');
    const offered = [gym.branchId, closed];
    const cases: Array<[string, string, number, string]> = [
      [gym.plan({ offeredBranchIds: offered, archived: true }), gym.branchId, 409, 'plan-archived'],
      [gym.planId, other, 409, 'not-offered-here'],
      [gym.plan({ offeredBranchIds: offered, shownOnPage: false }), gym.branchId, 422, 'plan-not-shown'],
      [randomUUID(), gym.branchId, 422, 'plan-not-shown'],
      [gym.plan({ offeredBranchIds: offered }), closed, 422, 'branch-not-active'],
    ];
    const portal = await Portal.of(gym);
    for (const [planId, branchId, status, reason] of cases) {
      for (const res of [await portal.figures(planId, branchId), await portal.place(170000, planId, branchId)]) {
        expect([res.status, slug(res)]).toEqual([status, reason]);
      }
    }
    expect((await portal.call('GET', '/api/v1/me/order/figures?planId=x&branchId=y')).status).toBe(400);
    const inactive = await Portal.of(gym, gym.client('INACTIVE'));
    expect(slug(await inactive.figures())).toBe('client-not-active');
    expect(await open(gym)).toHaveLength(0);
  });

  it('a total that is not the one shown orders nothing and answers with the figures as they are', async () => {
    const gym = await Gym.ready(service);
    const portal = await Portal.of(gym);
    service.deps.plans.get(gym.planId)!.basePrice = 130000;
    const res = await portal.place(170000);
    expect([res.status, slug(res)]).toEqual([422, 'amount-mismatch']);
    expect(res.body.figures).toMatchObject({ basePrice: 130000, enrollmentFee: 50000, total: 180000 });
    expect(await portal.order()).toBeNull();
  });

  it('there is one open order over twenty at once, of the same plan or of different ones', async () => {
    const gym = await Gym.ready(service);
    const portal = await Portal.of(gym);
    const other = gym.plan({ offeredBranchIds: [gym.branchId], basePrice: 90000 });
    const all = await Promise.all(Array.from({ length: 20 }, (_, i) => (i % 2 ? portal.place(170000) : portal.place(140000, other))));
    expect(all.map((r) => r.status)).toEqual(Array(20).fill(201));
    expect(await open(gym)).toHaveLength(1);
  });

  it('ordering the same again keeps the order; ordering another plan replaces it', async () => {
    const gym = await Gym.ready(service);
    const portal = await Portal.of(gym);
    const first = await portal.ordered();
    expect(await portal.ordered()).toBe(first);
    const other = gym.plan({ offeredBranchIds: [gym.branchId], basePrice: 90000, name: 'Quincenal' });
    const second = await portal.ordered(140000, other);
    expect(second).not.toBe(first);
    expect(await portal.order()).toMatchObject({ orderId: second, planName: 'Quincenal', status: 'OPEN', total: 140000 });
    expect(await asOwner('SELECT state, close_reason FROM orders WHERE id = $1', [first])).toEqual([{ state: 'CLOSED', close_reason: 'REPLACED' }]);
  });

  it('is dropped, and dropping what is not there is no error', async () => {
    const gym = await Gym.ready(service);
    const portal = await Portal.of(gym);
    expect((await portal.drop()).status).toBe(204);
    await portal.ordered();
    expect((await portal.drop()).status).toBe(204);
    expect(await portal.order()).toBeNull();
  });

  it('cannot be changed or dropped while it is being paid, and can once the attempt ended', async () => {
    const gym = await Gym.ready(service);
    const portal = await Portal.of(gym);
    const payments = new PaymentPart(gym);
    const orderId = await portal.ordered();
    await payments.announce(orderId, 'STARTED');
    expect((await portal.order()).status).toBe('PAYING');
    for (const res of [await portal.place(170000), await portal.drop()]) expect([res.status, slug(res)]).toEqual([409, 'order-being-paid']);
    await payments.announce(orderId, 'ENDED');
    expect(await portal.order()).toMatchObject({ status: 'OPEN', lastAttemptEnded: true });
    expect((await portal.drop()).status).toBe(204);
  });

  it('holds its price for 24 hours, then expires and the next one takes the new price', async () => {
    const gym = await Gym.ready(service);
    const portal = await Portal.of(gym);
    const orderId = await portal.ordered();
    service.deps.plans.get(gym.planId)!.basePrice = 150000;
    expect(await portal.order()).toMatchObject({ orderId, total: 170000 });
    const [row] = await asOwner<{ hours: number }>('SELECT extract(epoch FROM holds_until - created_at)::int / 3600 AS hours FROM orders WHERE id = $1', [orderId]);
    expect(row.hours).toBe(24);
    await age(orderId, 25);
    expect(await portal.order()).toBeNull();
    expect((await portal.place(200000)).status).toBe(201);
    expect(await open(gym)).toHaveLength(1);
  });

  it('closes when its plan is archived, hidden or no longer offered there, and says so for a day', async () => {
    const gym = await Gym.ready(service);
    const changes: Array<(planId: string) => void> = [
      (id) => (service.deps.plans.get(id)!.archived = true),
      (id) => (service.deps.plans.get(id)!.shownOnPage = false),
      (id) => (service.deps.plans.get(id)!.offeredBranchIds = []),
    ];
    for (const change of changes) {
      const planId = gym.plan({ offeredBranchIds: [gym.branchId] });
      const portal = await Portal.of(gym);
      const orderId = await portal.ordered(170000, planId);
      change(planId);
      expect(await portal.order()).toMatchObject({ orderId, status: 'CLOSED', closeReason: 'NOT_SOLD_NOW', payUrl: null });
      await age(orderId, 25);
      expect(await portal.order()).toBeNull();
    }
  });

  it('is returned as it is when Catalog does not answer', async () => {
    const gym = await Gym.ready(service);
    const portal = await Portal.of(gym);
    const orderId = await portal.ordered();
    service.deps.down.add('catalog');
    try {
      expect(await portal.order()).toMatchObject({ orderId, status: 'OPEN' });
      expect((await portal.figures()).status).toBe(503);
    } finally {
      service.deps.down.delete('catalog');
    }
  });

  it('says where to pay only while the gym is connected and there is something to pay', async () => {
    const gym = await Gym.ready(service);
    const portal = await Portal.of(gym);
    const payments = new PaymentPart(gym);
    const orderId = await portal.ordered();
    expect((await portal.order()).payUrl).toBeNull();
    await payments.connect();
    expect((await portal.order()).payUrl).toBe(`https://pagos.example/pagar?gym=${gym.tenantId}&order=${orderId}`);
    await payments.connect('https://pagos.example/pagar', false);
    expect((await portal.order()).payUrl).toBeNull();

    await payments.connect();
    service.deps.configure(gym.tenantId, { enrollmentFee: 0 });
    const free = await Portal.of(gym);
    const freeId = await free.ordered(0, gym.plan({ offeredBranchIds: [gym.branchId], basePrice: 0 }));
    expect((await free.order()).payUrl).toBeNull();
    expect((await payments.read(freeId)).body).toMatchObject({ payable: false, reason: 'nothing-to-pay' });
  });

  it('is never another client\'s, of this gym or of another', async () => {
    const gym = await Gym.ready(service);
    const elsewhere = await Gym.ready(service);
    const portal = await Portal.of(gym);
    const orderId = await portal.ordered();
    for (const stranger of [await Portal.of(gym), await Portal.of(elsewhere), await Portal.of(elsewhere, portal.clientId)]) {
      expect(await stranger.order()).toBeNull();
      expect((await stranger.drop()).status).toBe(204);
    }
    expect((await portal.order()).orderId).toBe(orderId);
    expect((await service.call('GET', '/api/v1/me/order', gym.token)).status).toBe(401);
  });
});
