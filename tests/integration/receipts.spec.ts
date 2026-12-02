import { Gym } from '../support/gym';
import { RunningService } from '../support/service';

/** US4 AS-3, FR-027, research R-411: every payment has a receipt, the same every time. */
describe('receipts', () => {
  let service: RunningService;
  beforeAll(async () => (service = await RunningService.start()));
  afterAll(() => service.stop());

  it('carries the gym, client, staff member, lines and total, from the payment\'s own records', async () => {
    const gym = await Gym.ready(service);
    const sold = await gym.enrolled({ code: 'ESTUDIANTES', amount: 146000, reference: 'VOUCHER-7' });
    const r = await gym.call('GET', `/api/v1/payments/${sold.paymentId}/receipt`);
    expect(r.status).toBe(200);
    expect(r.body).toEqual({
      receiptNumber: 1,
      gymName: 'Gimnasio Norte',
      clientId: sold.clientId,
      clientName: 'Ana Ruiz',
      paidAt: expect.any(String),
      method: 'Efectivo',
      receivedByStaffId: gym.staffId,
      staffName: 'Laura Recepción',
      reference: 'VOUCHER-7',
      lines: [{ description: 'Inscripción', amount: 50000 }, { description: 'Membresía', amount: 96000 }],
      total: 146000,
      currency: 'COP',
    });
  });

  it('is the same document every time, whatever changed since', async () => {
    const gym = await Gym.ready(service);
    const sold = await gym.enrolled();
    const first = (await gym.call('GET', `/api/v1/payments/${sold.paymentId}/receipt`)).body;
    service.deps.plans.get(gym.planId)!.basePrice = 1;
    service.deps.configure(gym.tenantId, { currency: 'USD', enrollmentFee: 1 });
    expect((await gym.call('GET', `/api/v1/payments/${sold.paymentId}/receipt`)).body).toEqual(first);
  });

  it('with People and Organization down, is produced without names', async () => {
    const gym = await Gym.ready(service);
    const sold = await gym.enrolled();
    service.deps.down.add('people');
    service.deps.down.add('organization');
    try {
      const r = await gym.call('GET', `/api/v1/payments/${sold.paymentId}/receipt`);
      expect(r.status).toBe(200);
      expect(r.body).toMatchObject({ gymName: null, clientName: null, staffName: null, total: 170000 });
    } finally {
      service.deps.down.clear();
    }
  });

  it('a renewal settled later shows its plan', async () => {
    const gym = await Gym.ready(service);
    const sold = await gym.enrolled();
    const m = await gym.call('GET', `/api/v1/memberships/${sold.membershipId}`);
    await gym.call('POST', `/api/v1/memberships/${sold.membershipId}/end`, {}, { 'If-Match': m.etag! });
    const charge = await gym.renew({ clientId: sold.clientId, branchId: gym.branchId, planId: gym.planId, onAccount: {} });
    const paid = await gym.pay({ clientId: sold.clientId, chargeIds: [charge.body.chargeId], paymentMethodId: gym.methodId, amount: 120000 });
    const r = (await gym.call('GET', `/api/v1/payments/${paid.body.paymentId}/receipt`)).body;
    expect(r).toMatchObject({ receiptNumber: 2, lines: [{ description: 'Renovación - Mensual Full', amount: 120000 }], total: 120000 });
  });
});
