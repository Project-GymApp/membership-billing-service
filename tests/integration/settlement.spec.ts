import { randomUUID } from 'node:crypto';
import { asOwner, outbox } from '../support/db';
import { Gym } from '../support/gym';
import { RunningService } from '../support/service';

/** US3 AS-3, AS-4; FR-017, FR-025, FR-026; SC-004. */
describe('paying a pending renewal', () => {
  let service: RunningService;
  beforeAll(async () => (service = await RunningService.start()));
  afterAll(() => service.stop());

  /** An enrolled client whose membership has ended, with a renewal on account. */
  async function owing(gym: Gym, extra: Record<string, unknown> = {}) {
    const sold = await gym.enrolled();
    const m = await gym.call('GET', `/api/v1/memberships/${sold.membershipId}`);
    await gym.call('POST', `/api/v1/memberships/${sold.membershipId}/end`, {}, { 'If-Match': m.etag! });
    const charge = await gym.renew({ clientId: sold.clientId, branchId: gym.branchId, planId: gym.planId, onAccount: {}, ...extra });
    if (charge.status !== 201) throw new Error(JSON.stringify(charge.body));
    return { ...sold, chargeId: charge.body.chargeId as string };
  }

  it('creates the membership from the terms the charge holds, even after the plan changed or was archived', async () => {
    const gym = await Gym.ready(service);
    const o = await owing(gym, { code: 'ESTUDIANTES' });
    const plan = service.deps.plans.get(gym.planId)!;
    plan.basePrice = 999999;
    plan.name = 'Otro';
    plan.archived = true;
    const res = await gym.pay({ clientId: o.clientId, chargeIds: [o.chargeId], paymentMethodId: gym.methodId, amount: 96000, reference: 'TRX-9' });
    expect(res.status).toBe(201);
    expect(res.body.membershipIds).toHaveLength(1);
    const m = (await gym.call('GET', `/api/v1/memberships/${res.body.membershipIds[0]}`)).body;
    expect(m).toMatchObject({ origin: 'RENEWAL', status: 'ACTIVE', finalPrice: 96000, plan: { name: 'Mensual Full', basePrice: 120000 }, promotion: { code: 'ESTUDIANTES' } });
    expect(m.previousMembershipId).toBe(o.membershipId);
    const [charge] = await asOwner<{ status: string; payment_id: string; membership_id: string }>(
      'SELECT status, payment_id, membership_id FROM charges WHERE id = $1', [o.chargeId]);
    expect(charge).toEqual({ status: 'PAID', payment_id: res.body.paymentId, membership_id: m.membershipId });
    const [payment] = await asOwner<{ reference: string; received_by_staff_id: string }>('SELECT reference, received_by_staff_id FROM payments WHERE id = $1', [res.body.paymentId]);
    expect(payment).toEqual({ reference: 'TRX-9', received_by_staff_id: gym.staffId });
    // Written in one transaction, often in one millisecond: their order is not a contract (001 events.md, Ordering).
    expect((await outbox(gym.tenantId)).slice(-3).map((e) => e.eventType).sort()).toEqual([
      'billing.charge.settled', 'billing.membership.renewed', 'billing.payment.registered',
    ]);
  });

  it('refuses an amount other than what is owed, with what is owed', async () => {
    const gym = await Gym.ready(service);
    const o = await owing(gym);
    const res = await gym.pay({ clientId: o.clientId, chargeIds: [o.chargeId], paymentMethodId: gym.methodId, amount: 100000 });
    expect([res.status, res.body.type, res.body.owed]).toEqual([422, expect.stringMatching(/amount-mismatch$/), 120000]);
  });

  it('refuses another client\'s charge, an unknown one, and a paid one', async () => {
    const gym = await Gym.ready(service);
    const o = await owing(gym);
    const someoneElse = await gym.enrolled();
    const wrong = await gym.pay({ clientId: someoneElse.clientId, chargeIds: [o.chargeId], paymentMethodId: gym.methodId, amount: 120000 });
    expect([wrong.status, wrong.body.type]).toEqual([422, expect.stringMatching(/charge-of-another-client$/)]);
    expect((await gym.pay({ clientId: o.clientId, chargeIds: [randomUUID()], paymentMethodId: gym.methodId, amount: 1 })).status).toBe(404);
    expect((await gym.pay({ clientId: o.clientId, chargeIds: [o.chargeId], paymentMethodId: gym.methodId, amount: 120000 })).status).toBe(201);
    // Now paid: with a new key it is refused, as the membership is active... or the charge is not pending.
    const again = await gym.pay({ clientId: o.clientId, chargeIds: [o.chargeId], paymentMethodId: gym.methodId, amount: 120000 });
    expect([again.status, again.body.type]).toEqual([409, expect.stringMatching(/charge-not-pending$/)]);
  });

  it('a retried and a concurrently duplicated payment: one payment, one settlement, one membership (SC-004)', async () => {
    const gym = await Gym.ready(service);
    const o = await owing(gym);
    const body = { clientId: o.clientId, chargeIds: [o.chargeId], paymentMethodId: gym.methodId, amount: 120000 };
    const key = randomUUID();
    const results = await Promise.all([gym.pay(body, key), gym.pay(body, key), gym.pay(body, key)]);
    const retried = await gym.pay(body, key);
    for (const r of [...results, retried]) expect([r.status, r.body]).toEqual([201, results[0].body]);
    expect(await asOwner('SELECT 1 FROM payments WHERE client_id = $1', [o.clientId])).toHaveLength(2); // enrollment + this
    expect(await asOwner(`SELECT 1 FROM memberships WHERE client_id = $1 AND origin = 'RENEWAL'`, [o.clientId])).toHaveLength(1);
  });

  it('two different keys paying one charge at once: exactly one succeeds', async () => {
    const gym = await Gym.ready(service);
    const o = await owing(gym);
    const body = { clientId: o.clientId, chargeIds: [o.chargeId], paymentMethodId: gym.methodId, amount: 120000 };
    const results = await Promise.all([gym.pay(body), gym.pay(body)]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(await asOwner(`SELECT 1 FROM memberships WHERE client_id = $1 AND origin = 'RENEWAL'`, [o.clientId])).toHaveLength(1);
  });

  it('refuses settling for a client who is no longer active', async () => {
    const gym = await Gym.ready(service);
    const o = await owing(gym);
    service.deps.clients.get(o.clientId)!.status = 'INACTIVE';
    const res = await gym.pay({ clientId: o.clientId, chargeIds: [o.chargeId], paymentMethodId: gym.methodId, amount: 120000 });
    expect([res.status, res.body.type]).toEqual([422, expect.stringMatching(/client-not-active$/)]);
  });
});
