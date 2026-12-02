import { asOwner, outbox } from '../support/db';
import { Gym } from '../support/gym';
import { RunningService } from '../support/service';

/** Clarification Q2, FR-021: staff void a pending renewal, with a reason. */
describe('voiding a pending renewal', () => {
  let service: RunningService;
  beforeAll(async () => (service = await RunningService.start()));
  afterAll(() => service.stop());

  async function pending(gym: Gym) {
    const sold = await gym.enrolled();
    const res = await gym.renew({ clientId: sold.clientId, branchId: gym.branchId, planId: gym.planId, onAccount: {} });
    return { ...sold, chargeId: res.body.chargeId as string };
  }

  it('keeps the charge voided with reason, actor and time; announces it; stops it counting; allows a new renewal', async () => {
    const gym = await Gym.ready(service);
    const p = await pending(gym);
    const res = await gym.call('POST', `/api/v1/charges/${p.chargeId}/void`, { reason: 'Se retiró del gimnasio' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: 'VOIDED', voidReason: 'Se retiró del gimnasio', overdue: false });
    const [row] = await asOwner<{ voided_by_staff_id: string; voided_at: Date }>('SELECT voided_by_staff_id, voided_at FROM charges WHERE id = $1', [p.chargeId]);
    expect(row.voided_by_staff_id).toBe(gym.staffId);
    expect((await outbox(gym.tenantId)).pop()).toMatchObject({
      eventType: 'billing.charge.voided', actorType: 'STAFF', actorStaffId: gym.staffId,
      payload: { chargeId: p.chargeId, clientId: p.clientId, reason: 'Se retiró del gimnasio' },
    });
    const outstanding = await gym.call('GET', '/api/v1/charges?status=PENDING');
    expect(outstanding.body.items).toHaveLength(0);
    const pay = await gym.pay({ clientId: p.clientId, chargeIds: [p.chargeId], paymentMethodId: gym.methodId, amount: 120000 });
    expect(pay.status).toBe(409);
    expect((await gym.renew({ clientId: p.clientId, branchId: gym.branchId, planId: gym.planId, onAccount: {} })).status).toBe(201);
  });

  it('needs a reason and memberships.write', async () => {
    const gym = await Gym.ready(service);
    const p = await pending(gym);
    expect((await gym.call('POST', `/api/v1/charges/${p.chargeId}/void`, {})).status).toBe(400);
    expect((await gym.call('POST', `/api/v1/charges/${p.chargeId}/void`, { reason: '  ' })).status).toBe(400);
    expect((await (await gym.as(['sales.write', 'payments.read'])).call('POST', `/api/v1/charges/${p.chargeId}/void`, { reason: 'x' })).status).toBe(403);
  });

  it('refuses a paid charge, a voided one, and an enrollment charge', async () => {
    const gym = await Gym.ready(service);
    const p = await pending(gym);
    expect((await gym.call('POST', `/api/v1/charges/${p.chargeId}/void`, { reason: 'x' })).status).toBe(200);
    const twice = await gym.call('POST', `/api/v1/charges/${p.chargeId}/void`, { reason: 'x' });
    expect([twice.status, twice.body.type]).toEqual([409, expect.stringMatching(/charge-not-pending$/)]);
    const [enrollmentCharge] = await asOwner<{ id: string }>('SELECT id FROM charges WHERE payment_id = $1 LIMIT 1', [p.paymentId]);
    expect((await gym.call('POST', `/api/v1/charges/${enrollmentCharge.id}/void`, { reason: 'x' })).status).toBe(409);
  });
});
