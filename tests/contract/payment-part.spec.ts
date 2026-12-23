import { randomUUID } from 'node:crypto';
import { Gym } from '../support/gym';
import { PaymentPart, Portal, age, slug } from '../support/portal';
import { RunningService } from '../support/service';

describe('the boundary with the payment part: C41, C42, C43 (017)', () => {
  let service: RunningService;
  beforeAll(async () => (service = await RunningService.start()));
  afterAll(() => service.stop());

  const ready = async () => {
    const gym = await Gym.ready(service);
    const portal = await Portal.of(gym);
    return { gym, portal, payments: new PaymentPart(gym), orderId: await portal.ordered() };
  };

  it('takes only a service token of the right audience and scope, naming the gym', async () => {
    const { gym, portal, orderId } = await ready();
    const routes: Array<[string, string, string, unknown]> = [
      ['GET', `/internal/v1/orders/${orderId}`, 'billing:order-read', undefined],
      ['PUT', `/internal/v1/orders/${orderId}/payments/r1`, 'billing:payment-announce', { state: 'APPROVED', amount: 170000, currency: 'COP' }],
      ['PUT', '/internal/v1/online-payment', 'billing:gym-connect', { connected: true, payUrl: 'https://pagos.example' }],
    ];
    const h = { 'X-Virtue-Tenant-Id': gym.tenantId };
    const client = await service.issuer.clientSession(gym.tenantId, portal.clientId);
    for (const [method, path, scope, body] of routes) {
      const others = routes.map((r) => r[2]).filter((s) => s !== scope).join(' ');
      const send = async (token: string | undefined, headers: Record<string, string> = h) => (await service.call(method, path, token, body, headers)).status;
      expect(await send(undefined)).toBe(401);
      expect(await send(gym.token)).toBe(401);
      expect(await send(client)).toBe(401);
      expect(await send(await service.issuer.service({ aud: 'catalog', scope }))).toBe(401);
      expect(await send(await service.issuer.service({ scope, expiresIn: -120 }))).toBe(401);
      expect(await send(await service.issuer.service({ scope: others }))).toBe(403);
      expect(await send(await service.issuer.service({ scope }), {})).toBe(400);
    }
    expect((await portal.order()).status).toBe('OPEN');
  });

  it('C41 says what to charge and whether it may be', async () => {
    const { gym, portal, payments, orderId } = await ready();
    expect((await payments.read(orderId)).body).toEqual({
      orderId, tenantId: gym.tenantId, amount: 170000, currency: 'COP', description: 'Mensual Full en Gimnasio Norte', payable: true, reason: null,
    });
    await age(orderId, 25);
    expect((await payments.read(orderId)).body).toMatchObject({ payable: false, reason: 'expired' });
    const next = await portal.ordered();
    expect((await payments.read(orderId)).body).toMatchObject({ payable: false, reason: 'closed' });
    await payments.paid(next);
    expect((await payments.read(next)).body).toMatchObject({ payable: false, reason: 'sold' });
  });

  it('an order of another gym, or none, is 404 in both', async () => {
    const { orderId } = await ready();
    const other = new PaymentPart(await Gym.ready(service));
    for (const id of [orderId, randomUUID()]) {
      expect((await other.read(id)).status).toBe(404);
      expect((await other.announce(id, 'STARTED')).status).toBe(404);
      expect((await other.announce(id, 'APPROVED')).status).toBe(404);
    }
  });

  it('C42: started, ended, approved; ended may still be approved; approved is final', async () => {
    const { payments, orderId, portal } = await ready();
    expect((await payments.announce(orderId, 'STARTED')).body).toEqual({ state: 'STARTED', outcome: null, reason: null });
    expect((await payments.announce(orderId, 'STARTED')).body).toEqual({ state: 'STARTED', outcome: null, reason: null });
    expect((await payments.announce(orderId, 'ENDED')).body).toEqual({ state: 'ENDED', outcome: null, reason: null });
    expect((await payments.announce(orderId, 'STARTED')).body.state).toBe('ENDED');
    const approved = await payments.announce(orderId, 'APPROVED');
    expect([approved.status, approved.body]).toEqual([200, { state: 'APPROVED', outcome: 'SOLD', reason: null }]);
    for (const state of ['STARTED', 'ENDED', 'APPROVED'] as const) {
      expect((await payments.announce(orderId, state, { amount: 1 })).body).toEqual({ state: 'APPROVED', outcome: 'SOLD', reason: null });
    }
    expect((await portal.order()).status).toBe('SOLD');
  });

  it('C42: only a start is refused, when the order can no longer be paid', async () => {
    const { payments, orderId, portal } = await ready();
    await portal.drop();
    const start = await payments.announce(orderId, 'STARTED');
    expect([start.status, slug(start)]).toEqual([409, 'order-not-payable']);
    expect((await payments.announce(orderId, 'ENDED')).status).toBe(200);
  });

  it('C42: a reference belongs to one order', async () => {
    const { gym, payments, orderId } = await ready();
    const another = await (await Portal.of(gym)).ordered();
    await payments.announce(orderId, 'STARTED', { reference: 'uno' });
    const res = await payments.announce(another, 'APPROVED', { reference: 'uno' });
    expect([res.status, slug(res)]).toEqual([409, 'reference-of-another-order']);
    const both = await Promise.all([orderId, another].map((id) => payments.announce(id, 'STARTED', { reference: 'dos' })));
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
  });

  it('C42: a malformed announcement keeps nothing', async () => {
    const { payments, orderId, portal } = await ready();
    const wrong = [{ reference: 'a b' }, { reference: 'x'.repeat(61) }, { state: 'PAID' }, { amount: -1 }, { amount: 1.234 }, { currency: 'cop' }, { means: 'x'.repeat(41) }, { extra: 1 }];
    for (const extra of wrong) {
      const reference = encodeURIComponent((extra as { reference?: string }).reference ?? 'r');
      expect([extra, (await payments.announce(orderId, 'APPROVED', { ...extra, reference })).status]).toEqual([extra, 400]);
    }
    expect((await portal.order()).status).toBe('OPEN');
  });

  it('C43 takes https, or http at localhost, and nothing else', async () => {
    const { payments } = await ready();
    for (const url of ['https://pagos.example/pagar', 'http://localhost:5175/pagar']) expect((await payments.connect(url)).status).toBe(204);
    for (const url of ['http://pagos.example', 'http://localhost.evil.example', 'javascript:alert(1)', 'https://u:p@pagos.example', 'pagos', `https://pagos.example/${'x'.repeat(500)}`]) {
      expect([url, (await payments.connect(url)).status]).toEqual([url, 400]);
    }
  });
});
