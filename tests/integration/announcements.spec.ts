import { Metrics } from '../../src/observability/metrics';
import { asOwner } from '../support/db';
import { Gym } from '../support/gym';
import { PaymentPart, Portal, age } from '../support/portal';
import { RunningService } from '../support/service';

describe('announcements of payment, however they arrive (017 SC-004)', () => {
  let service: RunningService;
  beforeAll(async () => (service = await RunningService.start()));
  afterAll(() => service.stop());

  const ready = async () => {
    const gym = await Gym.ready(service);
    const portal = await Portal.of(gym);
    return { gym, portal, payments: new PaymentPart(gym) };
  };
  const count = async (table: string, clientId: string) =>
    (await asOwner<{ n: number }>(`SELECT count(*)::int AS n FROM ${table} WHERE client_id = $1`, [clientId]))[0].n;
  const sales = async (clientId: string) => [await count('enrollments', clientId), await count('memberships', clientId), await count('payments', clientId)];
  const end = async (gym: Gym, clientId: string) => {
    const { active } = (await gym.call('GET', `/api/v1/clients/${clientId}/memberships`)).body;
    await gym.call('POST', `/api/v1/memberships/${active.membershipId}/end`, {}, { 'If-Match': `"${active.version}"` });
  };
  const atDesk = (gym: Gym, clientId: string) =>
    gym.enroll({ clientId, branchId: gym.branchId, planId: gym.planId, paymentMethodId: gym.methodId, amount: 170000 });

  it('the same approval twenty times at once is one sale', async () => {
    const { portal, payments } = await ready();
    const orderId = await portal.ordered();
    const all = await Promise.all(Array.from({ length: 20 }, () => payments.announce(orderId, 'APPROVED')));
    for (const r of all) expect([r.status, r.body.state]).toEqual([200, 'APPROVED']);
    expect((await payments.announce(orderId, 'APPROVED')).body.outcome).toBe('SOLD');
    expect(await sales(portal.clientId)).toEqual([1, 1, 1]);
  });

  it('leaves nobody, no reference and no address to pay at in what it logs, measures or refuses (FR-036)', async () => {
    const written: string[] = [];
    const spies = [process.stdout, process.stderr].map((stream) => jest.spyOn(stream, 'write').mockImplementation((chunk) => written.push(String(chunk)) > 0));
    const { gym, payments } = await ready();
    const payUrl = 'https://pagos.example/direccion-reservada';
    const secret = { reference: 'ref-que-nadie-ve', means: 'Medio reservado' };
    try {
      await payments.connect(payUrl);
      const portal = await Portal.of(gym);
      const orderId = await portal.ordered();
      await payments.announce(orderId, 'STARTED', secret);
      service.deps.down.add('people');
      written.push(JSON.stringify((await payments.announce(orderId, 'APPROVED', { ...secret, reference: `${secret.reference}-1` })).body));
      service.deps.down.delete('people');
      written.push(JSON.stringify((await payments.announce(orderId, 'APPROVED', { ...secret, amount: 1 })).body));
      written.push(JSON.stringify((await payments.announce(orderId, 'APPROVED', { ...secret, currency: 'pesos' })).body));
      written.push(JSON.stringify((await payments.announce(orderId, 'STARTED', { ...secret, reference: `${secret.reference}-2` })).body));
      written.push(JSON.stringify((await payments.connect(`javascript:${payUrl}`)).body));
      written.push(await service.core.get(Metrics).scrape());
      for (const text of [...Object.values(secret), payUrl, portal.clientId]) expect(written.filter((line) => line.includes(text))).toEqual([]);
      expect(written.join('')).toContain('payment kept, to be completed');
    } finally {
      service.deps.down.clear();
      spies.forEach((spy) => spy.mockRestore());
    }
  });

  it('two payments of one order at once: one sells, the other is kept as already sold', async () => {
    const { portal, payments } = await ready();
    const orderId = await portal.ordered();
    const answers = await Promise.all(['uno', 'dos'].map((r) => payments.paid(orderId, 170000, r)));
    expect(answers.map((a) => [a.body.outcome, a.body.reason]).sort()).toEqual([['SOLD', null], ['UNSOLD', 'already-sold']]);
    expect(await sales(portal.clientId)).toEqual([1, 1, 1]);
    expect((await portal.order()).status).toBe('SOLD');
  });

  it('nothing but an approval sells: a start, an end, or both, in any order', async () => {
    const { portal, payments } = await ready();
    const orderId = await portal.ordered();
    await payments.announce(orderId, 'ENDED', { reference: 'a' });
    await payments.announce(orderId, 'STARTED', { reference: 'a' });
    await payments.announce(orderId, 'STARTED', { reference: 'b' });
    expect(await sales(portal.clientId)).toEqual([0, 0, 0]);
    await payments.announce(orderId, 'APPROVED', { reference: 'a' });
    expect(await sales(portal.clientId)).toEqual([1, 1, 1]);
  });

  it.each([[{ amount: 169999.99 }], [{ amount: 340000 }], [{ currency: 'USD' }]])('an approval of %j does not sell, and the money is kept', async (altered) => {
    const { portal, payments } = await ready();
    const orderId = await portal.ordered();
    await payments.announce(orderId, 'STARTED');
    expect((await payments.announce(orderId, 'APPROVED', altered)).body).toEqual({ state: 'APPROVED', outcome: 'UNSOLD', reason: 'amount-mismatch' });
    expect(await sales(portal.clientId)).toEqual([0, 0, 0]);
    expect((await portal.order()).status).toBe('NOT_SOLD');
  });

  it('desk and web at the same instant: one sale, no deadlock, and the other told why', async () => {
    const { gym, payments } = await ready();
    for (let round = 0; round < 8; round++) {
      const portal = await Portal.of(gym);
      const orderId = await portal.ordered();
      await payments.announce(orderId, 'STARTED');
      const online = () => payments.announce(orderId, 'APPROVED');
      const desk = () => atDesk(gym, portal.clientId);
      const [a, b] = round % 2 ? await Promise.all([online(), desk()]) : (await Promise.all([desk(), online()])).reverse();
      const sold = a.body.outcome === 'SOLD';
      expect([a.body.outcome, a.body.reason]).toEqual(sold ? ['SOLD', null] : ['UNSOLD', 'sold-at-desk']);
      expect(b.status).toBe(sold ? 409 : 201);
      expect(await sales(portal.clientId)).toEqual([1, 1, 1]);
    }
  });

  it('sold at the desk while it was being paid: the money is kept', async () => {
    const { gym, portal, payments } = await ready();
    const orderId = await portal.ordered();
    await payments.announce(orderId, 'STARTED');
    expect((await atDesk(gym, portal.clientId)).status).toBe(201);
    expect(await portal.order()).toMatchObject({ status: 'CLOSED', closeReason: 'SOLD_AT_DESK' });
    expect((await payments.announce(orderId, 'APPROVED')).body).toMatchObject({ outcome: 'UNSOLD', reason: 'sold-at-desk' });
    expect((await portal.order()).status).toBe('NOT_SOLD');
    expect(await sales(portal.clientId)).toEqual([1, 1, 1]);
  });

  it('a renewal recorded on account meanwhile: the money is kept', async () => {
    const { gym, payments } = await ready();
    const { clientId } = await gym.enrolled();
    await end(gym, clientId);
    const portal = await Portal.of(gym, clientId);
    const orderId = await portal.ordered(120000);
    await payments.announce(orderId, 'STARTED', { amount: 120000 });
    await gym.renew({ clientId, branchId: gym.branchId, planId: gym.planId, onAccount: {} });
    expect((await payments.announce(orderId, 'APPROVED', { amount: 120000 })).body).toMatchObject({ outcome: 'UNSOLD', reason: 'renewal-pending' });
    expect(await sales(clientId)).toEqual([1, 1, 1]);
  });

  it('a client deactivated meanwhile: the money is kept', async () => {
    const { portal, payments } = await ready();
    const orderId = await portal.ordered();
    service.deps.clients.get(portal.clientId)!.status = 'INACTIVE';
    expect((await payments.announce(orderId, 'APPROVED')).body).toMatchObject({ outcome: 'UNSOLD', reason: 'client-inactive' });
  });

  it('an order dropped, or expired, before any payment started: the money is kept', async () => {
    const { gym, portal, payments } = await ready();
    const dropped = await portal.ordered();
    await portal.drop();
    expect((await payments.announce(dropped, 'APPROVED')).body).toMatchObject({ outcome: 'UNSOLD', reason: 'order-closed' });
    const late = await Portal.of(gym);
    const expired = await late.ordered();
    await age(expired, 25);
    expect((await payments.announce(expired, 'APPROVED')).body).toMatchObject({ outcome: 'UNSOLD', reason: 'order-closed' });
    expect((await late.order()).status).toBe('NOT_SOLD');
  });

  it('an order expired, a plan archived or a branch closed are honoured when the payment started in time', async () => {
    const { gym, payments } = await ready();
    const changes: Array<(planId: string, orderId: string) => unknown> = [
      (_plan, orderId) => age(orderId, 26),
      (planId) => (service.deps.plans.get(planId)!.archived = true),
      () => (service.deps.branches.get(gym.branchId)!.status = 'INACTIVE'),
    ];
    for (const change of changes) {
      service.deps.branches.get(gym.branchId)!.status = 'ACTIVE';
      const planId = gym.plan({ offeredBranchIds: [gym.branchId] });
      const portal = await Portal.of(gym);
      const orderId = await portal.ordered(170000, planId);
      await payments.announce(orderId, 'STARTED');
      await change(planId, orderId);
      expect((await portal.order()).status).toBe('PAYING');
      expect((await payments.announce(orderId, 'APPROVED')).body.outcome).toBe('SOLD');
      expect(await sales(portal.clientId)).toEqual([1, 1, 1]);
    }
  });
});
