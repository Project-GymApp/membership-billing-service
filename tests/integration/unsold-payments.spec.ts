import { randomUUID } from 'node:crypto';
import { outbox } from '../support/db';
import { Gym } from '../support/gym';
import { PaymentPart, Portal, slug } from '../support/portal';
import { RunningService } from '../support/service';

describe('money that arrived and could not become a sale (017 FR-027)', () => {
  let service: RunningService;
  beforeAll(async () => (service = await RunningService.start()));
  afterAll(() => service.stop());

  const kept = async (gym: Gym, amount = 1000, reference: string = randomUUID()) => {
    const portal = await Portal.of(gym);
    await new PaymentPart(gym).paid(await portal.ordered(), amount, reference);
    return portal.clientId;
  };

  it('is listed with its reason, resolved once with who and how, and is never revenue', async () => {
    const gym = await Gym.ready(service);
    const clientId = await kept(gym, 1000, 'REF-9');
    const list = async (query = 'resolved=false') => (await gym.call('GET', `/api/v1/online-payments?${query}`)).body;
    const before = await list();
    expect(before).toEqual({
      total: 1, nextCursor: null,
      items: [{
        onlinePaymentId: expect.any(String), clientId, planName: 'Mensual Full', amount: 1000, currency: 'COP', means: 'Nequi', reference: 'REF-9',
        approvedAt: expect.any(String), reason: 'amount-mismatch', resolvedAt: null, resolvedByStaffId: null, resolution: null,
      }],
    });
    const id = before.items[0].onlinePaymentId;
    const path = `/api/v1/online-payments/${id}/resolve`;
    for (const resolution of ['', '  x ', 'x'.repeat(301), undefined]) expect((await gym.call('POST', path, { resolution })).status).toBe(400);
    const both = await Promise.all([1, 2].map(() => gym.call('POST', path, { resolution: 'Se devolvió por Nequi' })));
    expect(both.map((r) => r.status).sort()).toEqual([204, 409]);
    expect(slug(both.find((r) => r.status === 409)!)).toBe('already-resolved');
    expect((await list()).total).toBe(0);
    expect((await list('resolved=true')).items[0]).toMatchObject({ resolvedByStaffId: gym.staffId, resolution: 'Se devolvió por Nequi', resolvedAt: expect.any(String) });
    expect((await list('')).total).toBe(1);

    const revenue = await gym.internal('/internal/v1/revenue/summary?from=2000-01-01T00:00:00Z&to=2100-01-01T00:00:00Z');
    expect(revenue.body.total).toBe(0);
    expect((await gym.call('GET', '/api/v1/payments')).body.items).toEqual([]);

    const events = (await outbox(gym.tenantId)).filter((e) => e.eventType.startsWith('billing.onlinePayment.'));
    expect(events.map((e) => [e.eventType, e.actorType, e.actorStaffId, e.payload])).toEqual([
      ['billing.onlinePayment.unsold', 'SYSTEM', null, { onlinePaymentId: id, clientId, amount: 1000, reason: 'amount-mismatch' }],
      ['billing.onlinePayment.resolved', 'STAFF', gym.staffId, { onlinePaymentId: id, clientId }],
    ]);
  });

  it('is read in pages, latest first, with the total of all', async () => {
    const gym = await Gym.ready(service);
    for (let i = 1; i <= 5; i++) await kept(gym, i * 1000);
    const seen: number[] = [];
    let cursor: string | null = null;
    do {
      const page: { total: number; items: Array<{ amount: number }>; nextCursor: string | null } = (await gym.call('GET', `/api/v1/online-payments?resolved=false&limit=2${cursor ? `&cursor=${cursor}` : ''}`)).body;
      expect(page.total).toBe(5);
      seen.push(...page.items.map((i) => i.amount));
      cursor = page.nextCursor;
    } while (cursor);
    expect(seen).toEqual([5000, 4000, 3000, 2000, 1000]);
  });

  it('needs payments.read, and another gym\'s is unknown; so is one that was sold', async () => {
    const gym = await Gym.ready(service);
    await kept(gym);
    const [item] = (await gym.call('GET', '/api/v1/online-payments')).body.items;
    const without = await gym.as(['sales.write', 'clients.read']);
    expect((await without.call('GET', '/api/v1/online-payments')).status).toBe(403);
    expect((await without.call('POST', `/api/v1/online-payments/${item.onlinePaymentId}/resolve`, { resolution: 'Devuelto' })).status).toBe(403);
    const other = await Gym.ready(service);
    expect((await other.call('GET', '/api/v1/online-payments')).body.total).toBe(0);
    for (const id of [item.onlinePaymentId, randomUUID()]) {
      expect((await other.call('POST', `/api/v1/online-payments/${id}/resolve`, { resolution: 'Devuelto' })).status).toBe(404);
    }
  });
});
