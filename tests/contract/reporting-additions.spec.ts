import { asOwner } from '../support/db';
import { Gym } from '../support/gym';
import { RunningService } from '../support/service';

/**
 * 009's additions (specs/009-reporting-service/contracts/sources.md): payments
 * carry the branch of sale, the staff member and the receipt; revenue groups by
 * branch of sale and per currency; C24 enrollments, C25 movements, C26 active
 * memberships for a set of clients.
 */
const ALL = 'from=2000-01-01T00:00:00Z&to=2100-01-01T00:00:00Z';

describe('C16 additions and C24-C26 (for Reporting, 009)', () => {
  let service: RunningService;
  beforeAll(async () => (service = await RunningService.start()));
  afterAll(() => service.stop());

  it('payments carry the branch where the sale was made, the staff member and the receipt; and filter by it', async () => {
    const gym = await Gym.ready(service);
    const sur = gym.branch();
    service.deps.plans.get(gym.planId)!.offeredBranchIds.push(sur);
    const a = await gym.enrolled();
    const b = await gym.enrolled({ branchId: sur });
    const items = (await gym.internal(`/internal/v1/payments?${ALL}`)).body.items;
    expect(items.map((p: { paymentId: string; branchId: string; receivedByStaffId: string; receiptNumber: number }) =>
      [p.paymentId, p.branchId, p.receivedByStaffId, p.receiptNumber])).toEqual([
      [a.paymentId, gym.branchId, gym.staffId, 1],
      [b.paymentId, sur, gym.staffId, 2],
    ]);
    expect((await gym.internal(`/internal/v1/payments?${ALL}&branchId=${sur}`)).body.items.map((p: { paymentId: string }) => p.paymentId)).toEqual([b.paymentId]);
  });

  it('revenue by branch of sale - a renewal settled later counts for its selling branch - and per currency', async () => {
    const gym = await Gym.ready(service);
    const sur = gym.branch();
    service.deps.plans.get(gym.planId)!.offeredBranchIds.push(sur);
    const a = await gym.enrolled();
    const m = await gym.call('GET', `/api/v1/memberships/${a.membershipId}`);
    await gym.call('POST', `/api/v1/memberships/${a.membershipId}/end`, {}, { 'If-Match': m.etag! });
    const charge = await gym.renew({ clientId: a.clientId, branchId: sur, planId: gym.planId, onAccount: {} });
    await gym.pay({ clientId: a.clientId, chargeIds: [charge.body.chargeId], paymentMethodId: gym.methodId, amount: 120000 });

    const r = (await gym.internal(`/internal/v1/revenue/summary?${ALL}&groupBy=branch&perCurrency=true`)).body;
    expect(r.totals).toEqual([{ currency: 'COP', total: 290000 }]);
    expect(r.groups).toEqual(expect.arrayContaining([
      { key: gym.branchId, currency: 'COP', total: 170000 },
      { key: sur, currency: 'COP', total: 120000 },
    ]));
    const onlySur = (await gym.internal(`/internal/v1/revenue/summary?${ALL}&branchId=${sur}&perCurrency=true`)).body;
    expect(onlySur.totals).toEqual([{ currency: 'COP', total: 120000 }]);

    service.deps.configure(gym.tenantId, { currency: 'USD' });
    await gym.enrolled();
    const two = (await gym.internal(`/internal/v1/revenue/summary?${ALL}&perCurrency=true`)).body;
    expect(two.totals).toEqual([{ currency: 'COP', total: 290000 }, { currency: 'USD', total: 170000 }]);
    expect((await gym.internal(`/internal/v1/revenue/summary?${ALL}`)).status).toBe(409);
  });

  it('C24 counts and lists enrollments in a period, optionally at a branch', async () => {
    const gym = await Gym.ready(service);
    const sur = gym.branch();
    service.deps.plans.get(gym.planId)!.offeredBranchIds.push(sur);
    const a = await gym.enrolled();
    await gym.enrolled({ branchId: sur });
    const all = (await gym.internal(`/internal/v1/enrollments?${ALL}`, 'billing:enrollments')).body;
    expect(all.count).toBe(2);
    const norte = (await gym.internal(`/internal/v1/enrollments?${ALL}&branchId=${gym.branchId}`, 'billing:enrollments')).body;
    expect([norte.count, norte.items[0].enrollmentId]).toEqual([1, a.enrollmentId]);
    expect((await gym.internal(`/internal/v1/enrollments?${ALL}`, 'billing:payments')).status).toBe(403);
  });

  it('C25 counts memberships started, ended and expired in a period, by plan', async () => {
    const gym = await Gym.ready(service);
    const a = await gym.enrolled();
    const b = await gym.enrolled();
    const m = await gym.call('GET', `/api/v1/memberships/${a.membershipId}`);
    await gym.call('POST', `/api/v1/memberships/${a.membershipId}/end`, {}, { 'If-Match': m.etag! });
    await gym.renew({ clientId: a.clientId, branchId: gym.branchId, planId: gym.planId, payNow: { paymentMethodId: gym.methodId, amount: 120000 } });
    await asOwner(`UPDATE memberships SET status = 'EXPIRED' WHERE id = $1`, [b.membershipId]);
    const r = (await gym.internal(`/internal/v1/memberships/movements?${ALL}&groupBy=plan`, 'billing:movements')).body;
    expect(r.groups).toEqual([{ planName: 'Mensual Full', enrollments: 2, renewals: 1, ended: 1, expired: 1 }]);
  });

  it('C26 gives the active membership of each client asked for; others, and other gyms\' clients, are absent', async () => {
    const gym = await Gym.ready(service);
    const a = await gym.enrolled();
    const other = await Gym.ready(service);
    const x = await other.enrolled();
    const token = await service.issuer.service({ scope: 'billing:client-memberships' });
    const r = await service.call('POST', '/internal/v1/clients/active-memberships', token, { clientIds: [a.clientId, x.clientId, gym.client()] }, { 'X-Virtue-Tenant-Id': gym.tenantId });
    expect(r.status).toBe(200);
    expect(r.body.items).toEqual([{ clientId: a.clientId, membershipId: a.membershipId, planName: 'Mensual Full', endsAt: expect.any(String) }]);
  });
});
