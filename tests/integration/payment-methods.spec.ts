import { Gym } from '../support/gym';
import { RunningService } from '../support/service';

/** US7, FR-030: the gym defines how it takes money. */
describe('payment methods', () => {
  let service: RunningService;
  beforeAll(async () => (service = await RunningService.start()));
  afterAll(() => service.stop());

  it('creates methods listed in display order, names unique ignoring case and spaces', async () => {
    const gym = await Gym.open(service);
    await gym.method('Tarjeta', 3);
    await gym.method('Efectivo', 1);
    await gym.method('Nequi', 2);
    const list = await gym.call('GET', '/api/v1/payment-methods');
    expect(list.body.items.map((m: { name: string }) => m.name)).toEqual(['Efectivo', 'Nequi', 'Tarjeta']);

    const dup = await gym.call('POST', '/api/v1/payment-methods', { name: '  efectivo ' });
    expect(dup.status).toBe(409);
    expect(dup.body.type).toMatch(/name-taken$/);
  });

  it('renames and reorders under If-Match; stale is 412, missing is 428', async () => {
    const gym = await Gym.open(service);
    const m = await gym.method('Nequi');
    expect((await gym.call('PATCH', `/api/v1/payment-methods/${m.paymentMethodId}`, { name: 'Daviplata' })).status).toBe(428);
    const ok = await gym.call('PATCH', `/api/v1/payment-methods/${m.paymentMethodId}`, { name: 'Daviplata', displayOrder: 5 }, { 'If-Match': `"${m.version}"` });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ name: 'Daviplata', displayOrder: 5, version: m.version + 1 });
    expect(ok.etag).toBe(`"${m.version + 1}"`);
    const stale = await gym.call('PATCH', `/api/v1/payment-methods/${m.paymentMethodId}`, { name: 'X' }, { 'If-Match': `"${m.version}"` });
    expect(stale.status).toBe(412);
  });

  it('deactivates and reactivates idempotently, never deleting; listing filters by status', async () => {
    const gym = await Gym.open(service);
    const m = await gym.method('Nequi');
    const off = await gym.call('POST', `/api/v1/payment-methods/${m.paymentMethodId}/deactivate`, undefined, { 'If-Match': `"${m.version}"` });
    expect(off.body.status).toBe('INACTIVE');
    const again = await gym.call('POST', `/api/v1/payment-methods/${m.paymentMethodId}/deactivate`, undefined, { 'If-Match': `"${off.body.version}"` });
    expect(again.body).toMatchObject({ status: 'INACTIVE', version: off.body.version });
    expect((await gym.call('GET', '/api/v1/payment-methods?status=ACTIVE')).body.items).toHaveLength(0);
    expect((await gym.call('GET', '/api/v1/payment-methods?status=INACTIVE')).body.items).toHaveLength(1);
    const on = await gym.call('POST', `/api/v1/payment-methods/${m.paymentMethodId}/reactivate`, undefined, { 'If-Match': `"${off.body.version}"` });
    expect(on.body.status).toBe('ACTIVE');
  });

  it('listing needs any of sales.write, payments.read, payment-methods.write; changes need payment-methods.write', async () => {
    const gym = await Gym.open(service);
    for (const perm of ['sales.write', 'payments.read', 'payment-methods.write']) {
      expect((await (await gym.as([perm])).call('GET', '/api/v1/payment-methods')).status).toBe(200);
    }
    expect((await (await gym.as(['memberships.read'])).call('GET', '/api/v1/payment-methods')).status).toBe(403);
    expect((await (await gym.as(['sales.write'])).call('POST', '/api/v1/payment-methods', { name: 'X' })).status).toBe(403);
    expect((await service.call('GET', '/api/v1/payment-methods')).status).toBe(401);
  });
});
