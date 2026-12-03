import { asOwner, outbox } from '../support/db';
import { Gym } from '../support/gym';
import { RunningService } from '../support/service';

/** US1, FR-001-FR-004: a receptionist enrolls a new client in one step. */
describe('enrollment', () => {
  let service: RunningService;
  beforeAll(async () => (service = await RunningService.start()));
  afterAll(() => service.stop());

  const sale = (gym: Gym, clientId: string, extra: Record<string, unknown> = {}) => ({
    clientId, branchId: gym.branchId, planId: gym.planId, paymentMethodId: gym.methodId, ...extra,
  });

  it('quotes the figures without recording anything', async () => {
    const gym = await Gym.ready(service);
    const clientId = gym.client();
    const q = await gym.call('POST', '/api/v1/quotes', { kind: 'ENROLLMENT', clientId, branchId: gym.branchId, planId: gym.planId, code: 'estudiantes' });
    expect(q.status).toBe(200);
    expect(q.body).toMatchObject({ basePrice: 120000, discountAmount: 24000, finalPrice: 96000, enrollmentFee: 50000, total: 146000, currency: 'COP' });
    expect(q.body.promotion).toMatchObject({ code: 'ESTUDIANTES', discountType: 'PERCENTAGE' });
    const renewal = await gym.call('POST', '/api/v1/quotes', { kind: 'RENEWAL', clientId, branchId: gym.branchId, planId: gym.planId });
    expect(renewal.body).toMatchObject({ enrollmentFee: 0, total: 120000 });
    expect(await asOwner('SELECT 1 FROM enrollments WHERE tenant_id = $1', [gym.tenantId])).toHaveLength(0);
  });

  it('records the enrollment, its membership, two paid charges, one payment, and the announcements', async () => {
    const gym = await Gym.ready(service);
    const clientId = gym.client();
    const other = gym.branch();
    gym.service.deps.plans.get(gym.planId)!.offeredBranchIds.push(other);
    const res = await gym.enroll(sale(gym, clientId, { code: 'ESTUDIANTES', amount: 146000, reference: 'R-1', notes: 'primera vez' }));
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ receiptNumber: 1 });
    const { enrollmentId, membershipId, paymentId } = res.body;

    const [enrollment] = await asOwner('SELECT * FROM enrollments WHERE id = $1', [enrollmentId]);
    expect(enrollment).toMatchObject({ client_id: clientId, branch_id: gym.branchId, enrollment_fee: '50000.00', currency: 'COP', created_by_staff_id: gym.staffId });

    const view = (await gym.call('GET', `/api/v1/memberships/${membershipId}`)).body;
    expect(view).toMatchObject({
      status: 'ACTIVE', origin: 'ENROLLMENT', finalPrice: 96000, discountAmount: 24000, currency: 'COP',
      plan: { planId: gym.planId, name: 'Mensual Full', durationValue: 1, durationUnit: 'MONTH', basePrice: 120000 },
      promotion: { code: 'ESTUDIANTES', discountType: 'PERCENTAGE', discountValue: 20 },
    });
    expect(view.authorizedBranchIds.sort()).toEqual([gym.branchId, other].sort());
    // Midnight in Bogota, one month on.
    expect(new Date(view.endsAt).getUTCHours()).toBe(5);

    const charges = await asOwner<{ origin: string; amount: string; status: string; payment_id: string }>(
      'SELECT origin, amount, status, payment_id FROM charges WHERE tenant_id = $1 ORDER BY origin', [gym.tenantId]);
    expect(charges).toEqual([
      { origin: 'ENROLLMENT_FEE', amount: '50000.00', status: 'PAID', payment_id: paymentId },
      { origin: 'MEMBERSHIP', amount: '96000.00', status: 'PAID', payment_id: paymentId },
    ]);
    const [payment] = await asOwner('SELECT amount, receipt_number, reference, received_by_staff_id FROM payments WHERE id = $1', [paymentId]);
    expect(payment).toEqual({ amount: '146000.00', receipt_number: 1, reference: 'R-1', received_by_staff_id: gym.staffId });
    expect(await asOwner('SELECT 1 FROM expiry_schedule WHERE membership_id = $1 AND done_at IS NULL', [membershipId])).toHaveLength(1);

    const types = (await outbox(gym.tenantId)).map((e) => e.eventType).sort();
    expect(types).toEqual([
      'billing.charge.created', 'billing.charge.created', 'billing.charge.settled', 'billing.charge.settled',
      'billing.enrollment.completed', 'billing.membership.created', 'billing.payment.registered',
    ]);
  });

  it('with an enrollment fee of zero creates no fee charge', async () => {
    const gym = await Gym.ready(service);
    service.deps.configure(gym.tenantId, { enrollmentFee: 0 });
    const res = await gym.enroll(sale(gym, gym.client(), { amount: 120000 }));
    expect(res.status).toBe(201);
    expect(await asOwner('SELECT origin FROM charges WHERE tenant_id = $1', [gym.tenantId])).toEqual([{ origin: 'MEMBERSHIP' }]);
  });

  it.each([
    ['an inactive client', (g: Gym) => ({ clientId: g.client('INACTIVE') }), 422, 'client-not-active'],
    ['another gym\'s client', (_g: Gym) => ({ clientId: service.deps.client('00000000-0000-4000-8000-000000000000') }), 422, 'client-not-active'],
    ['a closed branch', (g: Gym) => ({ branchId: g.branch('INACTIVE') }), 422, 'branch-not-active'],
    ['an archived plan', (g: Gym) => ({ planId: g.plan({ offeredBranchIds: [g.branchId], archived: true }) }), 409, 'plan-archived'],
    ['a plan not offered there', (g: Gym) => ({ planId: g.plan({ offeredBranchIds: [g.branch()] }) }), 409, 'not-offered-here'],
    ['an invalid code', () => ({ code: 'NOEXISTE' }), 422, 'invalid-code'],
  ])('refuses %s and records nothing', async (_what, change, status, slug) => {
    const gym = await Gym.ready(service);
    const res = await gym.enroll({ ...sale(gym, gym.client(), { amount: 170000 }), ...change(gym) });
    expect([res.status, res.body.type.split('/').pop()]).toEqual([status, slug]);
    expect(await asOwner('SELECT 1 FROM enrollments WHERE tenant_id = $1 UNION ALL SELECT 1 FROM outbox WHERE tenant_id = $1', [gym.tenantId])).toHaveLength(0);
  });

  it('when several checks fail, reports the same one every time - whichever dependency answers first', async () => {
    const gym = await Gym.ready(service);
    const closedAndNotOffered = gym.branch('INACTIVE');
    service.deps.slow.set('organization', 300);
    try {
      for (let i = 0; i < 3; i++) {
        const res = await gym.enroll(sale(gym, gym.client(), { branchId: closedAndNotOffered, amount: 170000 }));
        expect([res.status, res.body.type]).toEqual([422, expect.stringMatching(/branch-not-active$/)]);
      }
    } finally {
      service.deps.slow.clear();
    }
  });

  it('refuses an inactive payment method with nothing recorded', async () => {
    const gym = await Gym.ready(service);
    const m = await gym.method('Nequi');
    await gym.call('POST', `/api/v1/payment-methods/${m.paymentMethodId}/deactivate`, undefined, { 'If-Match': `"${m.version}"` });
    const res = await gym.enroll(sale(gym, gym.client(), { paymentMethodId: m.paymentMethodId, amount: 170000 }));
    expect([res.status, res.body.type]).toEqual([422, expect.stringMatching(/payment-method-not-active$/)]);
    expect(await asOwner('SELECT 1 FROM enrollments WHERE tenant_id = $1', [gym.tenantId])).toHaveLength(0);
  });

  it.each(['people', 'organization', 'catalog'] as const)('with %s down answers 503 and records nothing', async (dep) => {
    const gym = await Gym.ready(service);
    service.deps.down.add(dep);
    try {
      const res = await gym.enroll(sale(gym, gym.client(), { amount: 170000 }));
      expect([res.status, res.body.type]).toEqual([503, expect.stringMatching(/dependency-unavailable$/)]);
    } finally {
      service.deps.down.delete(dep);
    }
    expect(await asOwner('SELECT 1 FROM enrollments WHERE tenant_id = $1', [gym.tenantId])).toHaveLength(0);
  });

  it('refuses an amount nobody was shown, with the real figures', async () => {
    const gym = await Gym.ready(service);
    const res = await gym.enroll(sale(gym, gym.client(), { amount: 140000 }));
    expect(res.status).toBe(409);
    expect(res.body.type).toMatch(/amount-changed$/);
    expect(res.body.figures).toMatchObject({ total: 170000, enrollmentFee: 50000, finalPrice: 120000 });
    expect(await asOwner('SELECT 1 FROM enrollments WHERE tenant_id = $1', [gym.tenantId])).toHaveLength(0);
  });

  it('refuses a second enrollment of one client: a returning client renews', async () => {
    const gym = await Gym.ready(service);
    const { clientId } = await gym.enrolled();
    const again = await gym.enroll(sale(gym, clientId, { amount: 170000 }));
    expect([again.status, again.body.type]).toEqual([409, expect.stringMatching(/already-enrolled$/)]);
  });

  it('requires an Idempotency-Key and sales.write', async () => {
    const gym = await Gym.ready(service);
    const body = sale(gym, gym.client(), { amount: 170000 });
    expect((await gym.call('POST', '/api/v1/enrollments', body)).status).toBe(400);
    const reader = await gym.as(['memberships.read', 'payments.read']);
    expect((await reader.enroll(body)).status).toBe(403);
  });

  it('numbers receipts per gym, from 1, with no gap after a refused sale', async () => {
    const gym = await Gym.ready(service);
    await gym.enrolled();
    await gym.enroll(sale(gym, gym.client(), { amount: 1 })); // refused
    const third = await gym.enrolled();
    expect(third.receiptNumber).toBe(2);
    const other = await Gym.ready(service);
    expect((await other.enrolled()).receiptNumber).toBe(1);
  });
});
