import { asOwner } from '../support/db';
import { Gym } from '../support/gym';
import { RunningService } from '../support/service';

/** US2, FR-005, SC-006: a sold membership never changes behind the gym's back. */
describe('history', () => {
  let service: RunningService;
  beforeAll(async () => (service = await RunningService.start()));
  afterAll(() => service.stop());

  it('keeps every recorded term after the plan, promotion, branches, fee and currency change', async () => {
    const gym = await Gym.ready(service);
    const sold = await gym.enrolled({ code: 'ESTUDIANTES', amount: 146000 });
    const before = {
      membership: (await gym.call('GET', `/api/v1/memberships/${sold.membershipId}`)).body,
      account: (await gym.call('GET', `/api/v1/clients/${sold.clientId}/memberships`)).body,
      payment: (await gym.call('GET', `/api/v1/payments/${sold.paymentId}`)).body,
      enrollment: await asOwner('SELECT * FROM enrollments WHERE id = $1', [sold.enrollmentId]),
    };

    const plan = service.deps.plans.get(gym.planId)!;
    plan.basePrice = 150000;
    plan.name = 'Mensual Premium';
    plan.durationValue = 2;
    plan.promotions.clear();
    plan.archived = true;
    service.deps.branches.get(gym.branchId)!.status = 'INACTIVE';
    service.deps.configure(gym.tenantId, { enrollmentFee: 80000, currency: 'USD', timezone: 'Europe/Madrid' });

    expect((await gym.call('GET', `/api/v1/memberships/${sold.membershipId}`)).body).toEqual(before.membership);
    expect((await gym.call('GET', `/api/v1/clients/${sold.clientId}/memberships`)).body).toEqual(before.account);
    expect((await gym.call('GET', `/api/v1/payments/${sold.paymentId}`)).body).toEqual(before.payment);
    expect(await asOwner('SELECT * FROM enrollments WHERE id = $1', [sold.enrollmentId])).toEqual(before.enrollment);
    expect(before.payment.currency).toBe('COP');
  });

  it('reads a full account with Catalog, People and Organization all down (SC-011)', async () => {
    const gym = await Gym.ready(service);
    const sold = await gym.enrolled();
    for (const d of ['people', 'organization', 'catalog'] as const) service.deps.down.add(d);
    try {
      const account = await gym.call('GET', `/api/v1/clients/${sold.clientId}/memberships`);
      expect(account.status).toBe(200);
      expect(account.body.active).toMatchObject({ membershipId: sold.membershipId, plan: { name: 'Mensual Full' } });
      expect(account.body.enrollment).toMatchObject({ enrollmentId: sold.enrollmentId, enrollmentFee: 50000, currency: 'COP' });
      expect((await gym.call('GET', `/api/v1/payments/${sold.paymentId}`)).status).toBe(200);
    } finally {
      service.deps.down.clear();
    }
  });

  it('memberships.read is required; another gym\'s membership is not found', async () => {
    const gym = await Gym.ready(service);
    const sold = await gym.enrolled();
    expect((await (await gym.as(['sales.write'])).call('GET', `/api/v1/memberships/${sold.membershipId}`)).status).toBe(403);
    const other = await Gym.open(service);
    expect((await other.call('GET', `/api/v1/memberships/${sold.membershipId}`)).status).toBe(404);
    expect((await other.call('GET', `/api/v1/clients/${sold.clientId}/memberships`)).body).toEqual({ enrollment: null, active: null, items: [] });
  });
});
