import { Gym } from '../support/gym';
import { RunningService } from '../support/service';

/** FR-031-FR-034, contracts/reporting.md: C14-C16 as Reporting will call them. */
const ALL = 'from=2000-01-01T00:00:00Z&to=2100-01-01T00:00:00Z';

describe('C14-C16', () => {
  let service: RunningService;
  beforeAll(async () => (service = await RunningService.start()));
  afterAll(() => service.stop());

  describe('C21: the five cases and the gym header, on every route', () => {
    const routes = (clientId: string) => [
      [`/internal/v1/clients/${clientId}/memberships`, 'billing:client-memberships'],
      [`/internal/v1/memberships/expiring?${ALL}`, 'billing:expiring-memberships'],
      [`/internal/v1/payments?${ALL}`, 'billing:payments'],
      ['/internal/v1/charges/outstanding', 'billing:payments'],
      [`/internal/v1/revenue/summary?${ALL}`, 'billing:payments'],
    ];

    it('401 without a token, with a session, another audience or expired; 403 without the scope; 400 without the gym', async () => {
      const gym = await Gym.ready(service);
      const { clientId } = await gym.enrolled();
      const h = { 'X-Virtue-Tenant-Id': gym.tenantId };
      for (const [path, scope] of routes(clientId)) {
        expect([path, (await service.call('GET', path, undefined, undefined, h)).status]).toEqual([path, 401]);
        expect([path, (await service.call('GET', path, gym.token, undefined, h)).status]).toEqual([path, 401]);
        expect([path, (await service.call('GET', path, await service.issuer.service({ aud: 'catalog', scope }), undefined, h)).status]).toEqual([path, 401]);
        expect([path, (await service.call('GET', path, await service.issuer.service({ scope, expiresIn: -120 }), undefined, h)).status]).toEqual([path, 401]);
        expect([path, (await service.call('GET', path, await service.issuer.service({ scope: 'billing:nothing' }), undefined, h)).status]).toEqual([path, 403]);
        expect([path, (await service.call('GET', path, await service.issuer.service({ scope }))).status]).toEqual([path, 400]);
        expect([path, (await gym.internal(path, scope)).status]).toEqual([path, 200]);
      }
    });

    it('the staff API refuses a service token', async () => {
      const gym = await Gym.ready(service);
      const token = await service.issuer.service();
      expect((await service.call('GET', '/api/v1/payments', token)).status).toBe(401);
      void gym;
    });
  });

  it('C14: the active membership and history, from own records', async () => {
    const gym = await Gym.ready(service);
    const sold = await gym.enrolled({ code: 'ESTUDIANTES', amount: 146000 });
    const r = (await gym.internal(`/internal/v1/clients/${sold.clientId}/memberships`)).body;
    expect(r.active).toMatchObject({ membershipId: sold.membershipId, planName: 'Mensual Full', finalPrice: 96000, currency: 'COP', authorizedBranchIds: [gym.branchId] });
    expect(r.items).toEqual([expect.objectContaining({ membershipId: sold.membershipId, status: 'ACTIVE', origin: 'ENROLLMENT' })]);
    service.deps.down.add('catalog');
    try {
      expect((await gym.internal(`/internal/v1/clients/${sold.clientId}/memberships`)).status).toBe(200);
    } finally {
      service.deps.down.clear();
    }
  });

  it('C15: active memberships ending in a period, optionally at a branch', async () => {
    const gym = await Gym.ready(service);
    const sold = await gym.enrolled();
    const m = (await gym.call('GET', `/api/v1/memberships/${sold.membershipId}`)).body;
    const end = Date.parse(m.endsAt);
    const window = (from: number, to: number, extra = '') =>
      gym.internal(`/internal/v1/memberships/expiring?from=${new Date(from).toISOString()}&to=${new Date(to).toISOString()}${extra}`);
    expect((await window(end - 1000, end + 1000)).body.items).toEqual([{ membershipId: sold.membershipId, clientId: sold.clientId, endsAt: m.endsAt }]);
    expect((await window(end + 1, end + 1000)).body.items).toEqual([]);
    expect((await window(end - 1000, end + 1000, `&branchId=${gym.branch()}`)).body.items).toEqual([]);
  });

  it('C16: payments, outstanding charges (voided never), and revenue by method or none (by branch: reporting-additions.spec)', async () => {
    const gym = await Gym.ready(service);
    const nequi = await gym.method('Nequi');
    const a = await gym.enrolled();
    await gym.enrolled({ paymentMethodId: nequi.paymentMethodId });
    const owing = await gym.renew({ clientId: a.clientId, branchId: gym.branchId, planId: gym.planId, onAccount: { dueAt: '2020-01-01T00:00:00Z' } });

    const payments = (await gym.internal(`/internal/v1/payments?${ALL}`)).body.items;
    expect(payments).toHaveLength(2);
    expect(payments[0]).toEqual({ paymentId: a.paymentId, clientId: a.clientId, amount: 170000, currency: 'COP', paidAt: expect.any(String), paymentMethodName: 'Efectivo',
      branchId: gym.branchId, receivedByStaffId: gym.staffId, receiptNumber: 1 });

    const outstanding = (await gym.internal('/internal/v1/charges/outstanding?overdueOnly=true')).body.items;
    expect(outstanding).toEqual([{ chargeId: owing.body.chargeId, clientId: a.clientId, amount: 120000, currency: 'COP', dueAt: '2020-01-01T00:00:00.000Z', overdue: true, origin: 'RENEWAL' }]);
    await gym.call('POST', `/api/v1/charges/${owing.body.chargeId}/void`, { reason: 'x' });
    expect((await gym.internal('/internal/v1/charges/outstanding')).body.items).toEqual([]);

    const byMethod = (await gym.internal(`/internal/v1/revenue/summary?${ALL}&groupBy=method`)).body;
    expect(byMethod).toEqual({ currency: 'COP', total: 340000, groups: [{ key: 'Efectivo', total: 170000 }, { key: 'Nequi', total: 170000 }] });
    expect((await gym.internal(`/internal/v1/revenue/summary?${ALL}`)).body).toEqual({ currency: 'COP', total: 340000, groups: [] });
    expect((await gym.internal(`/internal/v1/revenue/summary?${ALL}&groupBy=branch`)).status).toBe(200); // 009 Q3
    expect((await gym.internal(`/internal/v1/revenue/summary?${ALL}&groupBy=plan`)).status).toBe(400);
  });

  it('C16 refuses to add two currencies', async () => {
    const gym = await Gym.ready(service);
    await gym.enrolled();
    service.deps.configure(gym.tenantId, { currency: 'USD' });
    await gym.enrolled();
    const r = await gym.internal(`/internal/v1/revenue/summary?${ALL}`);
    expect([r.status, r.body.type]).toEqual([409, expect.stringMatching(/mixed-currency$/)]);
  });
});
