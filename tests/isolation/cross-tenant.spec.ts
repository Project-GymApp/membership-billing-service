import { randomUUID } from 'node:crypto';
import { Gym } from '../support/gym';
import { RunningService } from '../support/service';

/**
 * User Story 8, FR-034, FR-043, SC-009: as gym A, every route against gym B's
 * records answers exactly as for identifiers that never existed, and gym A's
 * lists and totals contain nothing of gym B.
 */
describe('cross-tenant (US8)', () => {
  let service: RunningService;
  let a: Gym;
  let b: Gym;
  let sold: { clientId: string; membershipId: string; paymentId: string; enrollmentId: string };
  let chargeB: string;

  beforeAll(async () => {
    service = await RunningService.start();
    a = await Gym.ready(service);
    b = await Gym.ready(service);
    await a.enrolled();
    sold = await b.enrolled();
    const m = await b.call('GET', `/api/v1/memberships/${sold.membershipId}`);
    await b.call('POST', `/api/v1/memberships/${sold.membershipId}/end`, {}, { 'If-Match': m.etag! });
    chargeB = (await b.renew({ clientId: sold.clientId, branchId: b.branchId, planId: b.planId, onAccount: {} })).body.chargeId;
  });

  afterAll(() => service.stop());

  const strip = (r: { status: number; body: unknown }) => ({ status: r.status, body: JSON.stringify(r.body ?? null).replace(/"traceId":"[^"]+"/, '') });
  const same = async (theirs: () => Promise<{ status: number; body: unknown }>, unknown: () => Promise<{ status: number; body: unknown }>) => {
    const [x, y] = [await theirs(), await unknown()];
    expect(strip(x)).toEqual(strip(y));
    return x;
  };

  it('staff routes on gym B\'s membership, charge, payment, method and client read as unknown', async () => {
    const methodB = b.methodId;
    const cases: Array<[string, (id: string) => string, unknown?, Record<string, string>?]> = [
      ['GET', (id) => `/api/v1/memberships/${id}`],
      ['PUT', (id) => `/api/v1/memberships/${id}/branches`, { branchIds: [a.branchId] }, { 'If-Match': '"2"' }],
      ['POST', (id) => `/api/v1/memberships/${id}/end`, {}, { 'If-Match': '"2"' }],
    ];
    for (const [method, path, body, headers] of cases) {
      const r = await same(() => a.call(method, path(sold.membershipId), body, headers), () => a.call(method, path(randomUUID()), body, headers));
      expect(r.status).toBe(404);
    }
    for (const [path, body] of [[`/api/v1/charges/${chargeB}/void`, { reason: 'x' }]] as const) {
      expect((await same(() => a.call('POST', path, body), () => a.call('POST', `/api/v1/charges/${randomUUID()}/void`, body))).status).toBe(404);
    }
    for (const p of [`/api/v1/payments/${sold.paymentId}`, `/api/v1/payments/${sold.paymentId}/receipt`, `/api/v1/payment-methods/${methodB}`]) {
      const unknown = p.replace(/[0-9a-f-]{36}/, randomUUID());
      expect((await same(() => a.call('GET', p), () => a.call('GET', unknown))).status).toBe(404);
    }
    expect((await same(
      () => a.call('PATCH', `/api/v1/payment-methods/${methodB}`, { name: 'x' }, { 'If-Match': '"1"' }),
      () => a.call('PATCH', `/api/v1/payment-methods/${randomUUID()}`, { name: 'x' }, { 'If-Match': '"1"' }),
    )).status).toBe(404);
    for (const p of [`/api/v1/clients/${sold.clientId}/memberships`, `/api/v1/clients/${sold.clientId}/charges`, `/api/v1/clients/${sold.clientId}/payments`]) {
      await same(() => a.call('GET', p), () => a.call('GET', p.replace(sold.clientId, randomUUID())));
    }
  });

  it('paying gym B\'s charge as gym A is unknown, and selling to gym B\'s client is refused', async () => {
    const pay = await a.pay({ clientId: sold.clientId, chargeIds: [chargeB], paymentMethodId: a.methodId, amount: 120000 });
    expect(pay.status).toBe(422); // gym B's client is not a client of gym A (People C2)
    const enroll = await a.enroll({ clientId: sold.clientId, branchId: a.branchId, planId: a.planId, paymentMethodId: a.methodId, amount: 170000 });
    expect([enroll.status, enroll.body.type]).toEqual([422, expect.stringMatching(/client-not-active$/)]);
    const ownClient = (await a.enrolled()).clientId;
    const foreignCharge = await a.pay({ clientId: ownClient, chargeIds: [chargeB], paymentMethodId: a.methodId, amount: 120000 });
    expect(foreignCharge.status).toBe(404);
  });

  it('gym A\'s lists and totals hold nothing of gym B', async () => {
    const lists = [
      await a.call('GET', '/api/v1/payments'),
      await a.call('GET', '/api/v1/charges'),
      await a.call('GET', '/api/v1/payment-methods'),
      await a.call('GET', `/api/v1/memberships?endingFrom=2000-01-01T00:00:00Z&endingTo=2100-01-01T00:00:00Z`),
    ];
    const text = JSON.stringify(lists.map((l) => l.body));
    for (const id of [sold.clientId, sold.membershipId, sold.paymentId, chargeB, b.methodId]) expect(text).not.toContain(id);
    const revenue = await a.internal('/internal/v1/revenue/summary?from=2000-01-01T00:00:00Z&to=2100-01-01T00:00:00Z');
    expect(revenue.body.total).toBe(170000 * 2); // gym A's two enrollments only
  });

  it('C14-C16 under gym A\'s header answer nothing of gym B', async () => {
    const c14 = await a.internal(`/internal/v1/clients/${sold.clientId}/memberships`);
    expect(c14.body).toEqual({ active: null, items: [], nextCursor: null });
    const c16 = await a.internal('/internal/v1/charges/outstanding');
    expect(JSON.stringify(c16.body)).not.toContain(chargeB);
  });
});
