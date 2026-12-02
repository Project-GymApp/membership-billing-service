import { randomUUID } from 'node:crypto';
import { asOwner } from '../support/db';
import { Gym } from '../support/gym';
import { RunningService } from '../support/service';

/** US1 AS-5, AS-6; FR-003, FR-004; SC-004, SC-005. */
describe('enrollment under concurrency and retries', () => {
  let service: RunningService;
  beforeAll(async () => (service = await RunningService.start()));
  afterAll(() => service.stop());

  it('two receptionists enrolling one client at two branches at once: one enrollment, one active membership', async () => {
    const gym = await Gym.ready(service);
    const second = gym.branch();
    service.deps.plans.get(gym.planId)!.offeredBranchIds.push(second);
    const clientId = gym.client();
    const body = (branchId: string) => ({ clientId, branchId, planId: gym.planId, paymentMethodId: gym.methodId, amount: 170000 });
    for (let round = 0; round < 3; round++) {
      const id = round === 0 ? clientId : gym.client();
      const results = await Promise.all([gym.enroll({ ...body(gym.branchId), clientId: id }), gym.enroll({ ...body(second), clientId: id })]);
      expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
      expect(results.find((r) => r.status === 409)!.body.type).toMatch(/already-enrolled$/);
      expect(await asOwner(`SELECT 1 FROM memberships WHERE client_id = $1 AND status = 'ACTIVE'`, [id])).toHaveLength(1);
      expect(await asOwner('SELECT 1 FROM payments WHERE client_id = $1', [id])).toHaveLength(1);
    }
  });

  it('the same Idempotency-Key, sequential or concurrent, records once and answers identically', async () => {
    const gym = await Gym.ready(service);
    const clientId = gym.client();
    const body = { clientId, branchId: gym.branchId, planId: gym.planId, paymentMethodId: gym.methodId, amount: 170000 };
    const key = randomUUID();
    const concurrent = await Promise.all([gym.enroll(body, key), gym.enroll(body, key), gym.enroll(body, key)]);
    const later = await gym.enroll(body, key);
    for (const r of [...concurrent, later]) {
      expect(r.status).toBe(201);
      expect(r.body).toEqual(concurrent[0].body);
    }
    expect(await asOwner('SELECT 1 FROM payments WHERE client_id = $1', [clientId])).toHaveLength(1);
    expect(await asOwner(`SELECT 1 FROM outbox WHERE tenant_id = $1 AND event_type = 'billing.payment.registered'`, [gym.tenantId])).toHaveLength(1);
  });

  it('a key already answered is answered even if a dependency is now down', async () => {
    const gym = await Gym.ready(service);
    const body = { clientId: gym.client(), branchId: gym.branchId, planId: gym.planId, paymentMethodId: gym.methodId, amount: 170000 };
    const key = randomUUID();
    const first = await gym.enroll(body, key);
    service.deps.down.add('catalog');
    try {
      expect(await gym.enroll(body, key)).toMatchObject({ status: 201, body: first.body });
    } finally {
      service.deps.down.delete('catalog');
    }
  });

  it('the same key with another body is 409 idempotency-key-reused', async () => {
    const gym = await Gym.ready(service);
    const key = randomUUID();
    const body = { clientId: gym.client(), branchId: gym.branchId, planId: gym.planId, paymentMethodId: gym.methodId, amount: 170000 };
    expect((await gym.enroll(body, key)).status).toBe(201);
    const other = await gym.enroll({ ...body, clientId: gym.client() }, key);
    expect([other.status, other.body.type]).toEqual([409, expect.stringMatching(/idempotency-key-reused$/)]);
  });

  it('a refused sale keeps nothing, so the same key may be retried once the cause is gone', async () => {
    const gym = await Gym.ready(service);
    const key = randomUUID();
    const body = { clientId: gym.client(), branchId: gym.branchId, planId: gym.planId, paymentMethodId: gym.methodId, amount: 170000 };
    service.deps.down.add('people');
    try {
      expect((await gym.enroll(body, key)).status).toBe(503);
    } finally {
      service.deps.down.delete('people');
    }
    expect((await gym.enroll(body, key)).status).toBe(201);
  });
});
