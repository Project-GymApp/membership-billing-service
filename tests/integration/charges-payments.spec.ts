import { asOwner } from '../support/db';
import { Gym } from '../support/gym';
import { RunningService } from '../support/service';
import { settle } from '../support/wait';

/** US4, FR-023-FR-028: staff see what is owed and what was paid. */
describe('charges and payments', () => {
  let service: RunningService;
  beforeAll(async () => (service = await RunningService.start()));
  afterAll(() => service.stop());

  async function owing(gym: Gym, dueAt?: string) {
    const sold = await gym.enrolled();
    const res = await gym.renew({ clientId: sold.clientId, branchId: gym.branchId, planId: gym.planId, onAccount: dueAt ? { dueAt } : {} });
    return { ...sold, chargeId: res.body.chargeId as string };
  }

  it('lists outstanding charges, overdue derived and first; a passing due date changes nothing', async () => {
    const gym = await Gym.ready(service);
    const later = await owing(gym, '2099-01-01T00:00:00.000Z');
    const overdue = await owing(gym, '2020-01-01T00:00:00.000Z');
    const list = await gym.call('GET', '/api/v1/charges?status=PENDING');
    expect(list.body.items.map((c: { chargeId: string }) => c.chargeId)).toEqual([overdue.chargeId, later.chargeId]);
    expect(list.body.items[0]).toMatchObject({ overdue: true, origin: 'RENEWAL', amount: 120000, currency: 'COP', description: 'Renovación - Mensual Full' });
    expect(list.body.items[1].overdue).toBe(false);
    const onlyOverdue = await gym.call('GET', '/api/v1/charges?overdueOnly=true');
    expect(onlyOverdue.body.items.map((c: { chargeId: string }) => c.chargeId)).toEqual([overdue.chargeId]);
    // Overdue is not stored and triggers nothing (FR-024, 001 Assumption 12).
    const [row] = await asOwner<{ status: string }>('SELECT status FROM charges WHERE id = $1', [overdue.chargeId]);
    expect(row.status).toBe('PENDING');
    expect((await gym.call('GET', `/api/v1/memberships/${overdue.membershipId}`)).body.status).toBe('ACTIVE');
  });

  it('a client\'s charges and payments, newest first', async () => {
    const gym = await Gym.ready(service);
    const o = await owing(gym);
    const charges = (await gym.call('GET', `/api/v1/clients/${o.clientId}/charges`)).body.items;
    expect(charges.map((c: { origin: string; status: string }) => [c.origin, c.status]).sort()).toEqual([
      ['ENROLLMENT_FEE', 'PAID'], ['MEMBERSHIP', 'PAID'], ['RENEWAL', 'PENDING'],
    ]);
    const payments = (await gym.call('GET', `/api/v1/clients/${o.clientId}/payments`)).body.items;
    expect(payments).toHaveLength(1);
    expect(payments[0]).toMatchObject({ paymentId: o.paymentId, amount: 170000, paymentMethodName: 'Efectivo', receiptNumber: 1, receivedByStaffId: gym.staffId });
  });

  it('searches payments by period, client, method and staff member, paged', async () => {
    const gym = await Gym.ready(service);
    const nequi = await gym.method('Nequi');
    const first = await gym.enrolled();
    await settle(20);
    const second = await gym.enrolled({ paymentMethodId: nequi.paymentMethodId });
    const third = await gym.enrolled();
    const ids = (r: { body: { items: Array<{ paymentId: string }> } }) => r.body.items.map((p) => p.paymentId);

    expect(ids(await gym.call('GET', '/api/v1/payments'))).toEqual([third.paymentId, second.paymentId, first.paymentId]);
    expect(ids(await gym.call('GET', `/api/v1/payments?paymentMethodId=${nequi.paymentMethodId}`))).toEqual([second.paymentId]);
    expect(ids(await gym.call('GET', `/api/v1/payments?clientId=${first.clientId}`))).toEqual([first.paymentId]);
    expect(ids(await gym.call('GET', `/api/v1/payments?staffId=${gym.staffId}`))).toHaveLength(3);
    const [p2] = await asOwner<{ paid_at: Date }>('SELECT paid_at FROM payments WHERE id = $1', [second.paymentId]);
    expect(ids(await gym.call('GET', `/api/v1/payments?from=${p2.paid_at.toISOString()}`))).toEqual([third.paymentId, second.paymentId]);

    const page1 = await gym.call('GET', '/api/v1/payments?limit=2');
    expect(ids(page1)).toEqual([third.paymentId, second.paymentId]);
    const page2 = await gym.call('GET', `/api/v1/payments?limit=2&cursor=${page1.body.nextCursor}`);
    expect([ids(page2), page2.body.nextCursor]).toEqual([[first.paymentId], null]);
  });

  it('a payment shows the charges it settled', async () => {
    const gym = await Gym.ready(service);
    const sold = await gym.enrolled();
    const p = (await gym.call('GET', `/api/v1/payments/${sold.paymentId}`)).body;
    expect(p.charges.map((c: { origin: string; amount: number }) => [c.origin, c.amount])).toEqual([['ENROLLMENT_FEE', 50000], ['MEMBERSHIP', 120000]]);
  });

  it('payments.read is required for every read', async () => {
    const gym = await Gym.ready(service);
    const sold = await gym.enrolled();
    const seller = await gym.as(['sales.write', 'memberships.read']);
    for (const p of ['/api/v1/charges', '/api/v1/payments', `/api/v1/payments/${sold.paymentId}`, `/api/v1/payments/${sold.paymentId}/receipt`, `/api/v1/clients/${sold.clientId}/charges`]) {
      expect([p, (await seller.call('GET', p)).status]).toEqual([p, 403]);
    }
  });
});
