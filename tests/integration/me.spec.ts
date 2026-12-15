import { randomUUID } from 'node:crypto';
import { Gym } from '../support/gym';
import { RunningService } from '../support/service';

/**
 * 013 US2/US3: a client sees their own membership, charges and payments with
 * the figures staff see (SC-007), and nobody else's (FR-040, FR-041).
 */
describe('client portal: /api/v1/me', () => {
  let service: RunningService;
  beforeAll(async () => (service = await RunningService.start()));
  afterAll(() => service.stop());

  const asClient = async (gym: Gym, clientId: string) => {
    const token = await service.issuer.clientSession(gym.tenantId, clientId);
    return (path: string) => service.call('GET', `/api/v1/me/${path}`, token);
  };

  it('the active membership, its branches by name, payments and outstanding charges, as staff see them', async () => {
    const gym = await Gym.ready(service);
    const sold = await gym.enrolled();
    expect((await gym.renew({ clientId: sold.clientId, branchId: gym.branchId, planId: gym.planId, onAccount: {} })).status).toBe(201);
    const me = await asClient(gym, sold.clientId);

    const staffView = (await gym.call('GET', `/api/v1/clients/${sold.clientId}/memberships`)).body;
    const membership = await me('membership');
    expect(membership.status).toBe(200);
    expect(membership.body.active).toEqual({ ...staffView.active, branches: [{ id: gym.branchId, name: 'Sede Norte' }] });
    expect(membership.body.lastEnded).toBeNull();

    expect((await me('memberships')).body.items).toEqual(staffView.items);
    expect((await me('payments')).body).toEqual((await gym.call('GET', `/api/v1/clients/${sold.clientId}/payments`)).body);
    const charges = (await me('charges')).body.items;
    expect(charges).toEqual((await gym.call('GET', `/api/v1/clients/${sold.clientId}/charges?status=PENDING`)).body.items);
    expect(charges).toHaveLength(1);
    expect(charges[0]).toMatchObject({ status: 'PENDING', dueAt: staffView.active.endsAt, overdue: false });
  });

  it('US2-5: a price changed after the sale shows the price paid', async () => {
    const gym = await Gym.ready(service);
    const sold = await gym.enrolled();
    service.deps.plans.get(gym.planId)!.basePrice = 999000;
    const me = await asClient(gym, sold.clientId);
    expect((await me('membership')).body.active.finalPrice).toBe(120000);
  });

  it('no membership: active null; Organization down: branches unnamed, never an error', async () => {
    const gym = await Gym.ready(service);
    expect((await (await asClient(gym, gym.client()))('membership')).body).toEqual({ active: null, lastEnded: null });

    const sold = await gym.enrolled();
    service.deps.down.add('organization');
    try {
      const res = await (await asClient(gym, sold.clientId))('membership');
      expect(res.status).toBe(200);
      expect(res.body.active.branches).toEqual([{ id: gym.branchId, name: null }]);
    } finally {
      service.deps.down.clear();
    }
  });

  it('FR-040, FR-041: another client of the gym, or of another gym, sees none of it', async () => {
    const gym = await Gym.ready(service);
    await gym.enrolled();
    const neighbour = await asClient(gym, gym.client());
    const stranger = await asClient(await Gym.open(service), randomUUID());
    for (const me of [neighbour, stranger]) {
      expect((await me('membership')).body).toEqual({ active: null, lastEnded: null });
      expect((await me('memberships')).body.items).toEqual([]);
      expect((await me('payments')).body.items).toEqual([]);
      expect((await me('charges')).body.items).toEqual([]);
    }
  });

  it('R-902: a staff session on a client route and a client session on a staff route are 401', async () => {
    const gym = await Gym.ready(service);
    const sold = await gym.enrolled();
    for (const path of ['membership', 'memberships', 'charges', 'payments']) {
      expect((await gym.call('GET', `/api/v1/me/${path}`)).status).toBe(401);
    }
    const token = await service.issuer.clientSession(gym.tenantId, sold.clientId);
    for (const path of [`/api/v1/clients/${sold.clientId}/memberships`, `/api/v1/clients/${sold.clientId}/payments`, '/api/v1/charges', '/api/v1/payment-methods']) {
      expect((await service.call('GET', path, token)).status).toBe(401);
    }
  });
});
