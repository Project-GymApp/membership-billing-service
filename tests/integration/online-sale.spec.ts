import { asOwner, outbox } from '../support/db';
import { Gym } from '../support/gym';
import { PaymentPart, Portal } from '../support/portal';
import { RunningService } from '../support/service';

type Row = Record<string, unknown>;

const OWN = new Set(['id', 'client_id', 'enrollment_id', 'membership_id', 'payment_id', 'previous_membership_id', 'payment_method_id', 'receipt_number', 'reference',
  'created_by_staff_id', 'received_by_staff_id', 'order_id', 'online_payment_id', 'created_at', 'updated_at', 'starts_at', 'enrolled_at', 'paid_at', 'terms']);

describe('an approved payment becomes the sale of 008 (017 FR-023)', () => {
  let service: RunningService;
  beforeAll(async () => (service = await RunningService.start()));
  afterAll(() => service.stop());

  const sale = async (clientId: string) => {
    const rows = (table: string) => asOwner<Row>(`SELECT * FROM ${table} WHERE client_id = $1 ORDER BY created_at`, [clientId]);
    const out: Record<string, Row[]> = {};
    for (const table of ['enrollments', 'memberships', 'charges', 'payments']) out[table] = await rows(table);
    const id = out.memberships.at(-1)!.id;
    out.branches = await asOwner('SELECT branch_id, active FROM membership_branches WHERE membership_id = $1 ORDER BY 1', [id]);
    out.activities = await asOwner('SELECT activity_id FROM membership_included_activities WHERE membership_id = $1 ORDER BY 1', [id]);
    out.expiry = await asOwner('SELECT due_at, done_at FROM expiry_schedule WHERE membership_id = $1', [id]);
    return out;
  };
  const figures = (s: Record<string, Row[]>) =>
    Object.fromEntries(Object.entries(s).map(([table, rows]) => [table, rows
      .map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => !OWN.has(k))))
      .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))]));

  const PLANS = [
    { durationValue: 10, durationUnit: 'DAY' as const, basePrice: 35000 },
    { durationValue: 2, durationUnit: 'WEEK' as const, basePrice: 61999.99 },
    { durationValue: 1, durationUnit: 'MONTH' as const, basePrice: 120000 },
    { durationValue: 1, durationUnit: 'YEAR' as const, basePrice: 990000 },
  ];

  it.each([50000, 0])('has the figures and rows of the same sale at the desk, enrolling and renewing, with a fee of %d', async (enrollmentFee) => {
    const gym = await Gym.ready(service);
    const payments = new PaymentPart(gym);
    service.deps.configure(gym.tenantId, { enrollmentFee });
    for (const spec of PLANS) {
      const planId = gym.plan({ ...spec, offeredBranchIds: [gym.branchId, gym.branch()], includedActivityIds: ['0b0f4a4e-7a0e-4d39-9d39-0a4f0f7d1c11'] });
      const total = Math.round((spec.basePrice + enrollmentFee) * 100) / 100;
      const desk = (await gym.enrolled({ planId, amount: total })).clientId;
      const portal = await Portal.of(gym);
      const order = await portal.ordered(total, planId);
      expect((await payments.paid(order, total)).body.outcome).toBe('SOLD');
      expect(figures(await sale(portal.clientId))).toEqual(figures(await sale(desk)));

      for (const clientId of [desk, portal.clientId]) {
        const active = (await gym.call('GET', `/api/v1/clients/${clientId}/memberships`)).body.active;
        await gym.call('POST', `/api/v1/memberships/${active.membershipId}/end`, {}, { 'If-Match': `"${active.version}"` });
      }
      const renewed = await gym.renew({ clientId: desk, branchId: gym.branchId, planId, payNow: { paymentMethodId: gym.methodId, amount: spec.basePrice } });
      expect(renewed.status).toBe(201);
      expect((await payments.paid(await portal.ordered(spec.basePrice, planId), spec.basePrice)).body.outcome).toBe('SOLD');
      const [online, atDesk] = [figures(await sale(portal.clientId)), figures(await sale(desk))];
      const without = (rows: Row[]) => rows.map(({ ended_at: _at, ended_by_staff_id: _by, ...r }) => r);
      expect({ ...online, memberships: without(online.memberships) }).toEqual({ ...atDesk, memberships: without(atDesk.memberships) });
    }
  });

  it('says the client made it: no staff member, the order, the means and the reference', async () => {
    const gym = await Gym.ready(service);
    const portal = await Portal.of(gym);
    const orderId = await portal.ordered();
    await new PaymentPart(gym).paid(orderId, 170000, 'WMP-123');
    const s = await sale(portal.clientId);
    for (const table of ['enrollments', 'memberships', 'charges']) {
      for (const row of s[table]) expect([table, row.created_by_staff_id, row.order_id]).toEqual([table, null, orderId]);
    }
    expect(s.payments[0]).toMatchObject({ received_by_staff_id: null, reference: 'WMP-123', online_payment_id: expect.any(String) });

    const order = await portal.order();
    expect(order).toMatchObject({ orderId, status: 'SOLD', membershipId: s.memberships[0].id, paymentId: s.payments[0].id, payUrl: null });
    const shown = { online: true, means: 'Nequi', reference: 'WMP-123', receivedByStaffId: null, paymentMethodName: 'Pago en línea' };
    expect((await portal.call('GET', '/api/v1/me/payments')).body.items).toEqual([expect.objectContaining(shown)]);
    expect((await gym.call('GET', `/api/v1/payments/${order.paymentId}`)).body).toMatchObject({ ...shown, charges: expect.any(Array) });
    expect((await gym.call('GET', `/api/v1/payments/${order.paymentId}/receipt`)).body).toMatchObject({
      online: true, means: 'Nequi', reference: 'WMP-123', receivedByStaffId: null, staffName: null, method: 'Pago en línea',
    });
    expect((await portal.call('GET', '/api/v1/me/membership')).body.active).toMatchObject({ membershipId: order.membershipId, soldByStaffId: null, online: true });

    const events = (await outbox(gym.tenantId)).filter((e) => e.payload.clientId === portal.clientId);
    expect(events.map((e) => e.eventType).sort()).toEqual([
      'billing.charge.created', 'billing.charge.created', 'billing.charge.settled', 'billing.charge.settled',
      'billing.enrollment.completed', 'billing.membership.created', 'billing.payment.registered',
    ]);
    for (const e of events) expect([e.actorType, e.actorStaffId]).toEqual(['CLIENT', null]);
  });

  it('counts in the revenue by method, and its payment method is made once and stays out of the desk', async () => {
    const gym = await Gym.ready(service);
    const payments = new PaymentPart(gym);
    const portals = await Promise.all(Array.from({ length: 8 }, () => Portal.of(gym)));
    const orders = await Promise.all(portals.map((p) => p.ordered()));
    const answers = await Promise.all(orders.map((id) => payments.paid(id)));
    expect(answers.map((a) => a.body.outcome)).toEqual(Array(8).fill('SOLD'));

    const methods = (await gym.call('GET', '/api/v1/payment-methods')).body.items as Array<{ paymentMethodId: string; kind: string; version: number; name: string }>;
    const online = methods.filter((m) => m.kind === 'ONLINE');
    expect(online).toHaveLength(1);
    const revenue = await gym.internal('/internal/v1/revenue/summary?from=2000-01-01T00:00:00Z&to=2100-01-01T00:00:00Z&groupBy=method');
    expect(revenue.body.total).toBe(170000 * 8);

    const { paymentMethodId, version } = online[0];
    const edits = [
      await gym.call('PATCH', `/api/v1/payment-methods/${paymentMethodId}`, { name: 'Otro' }, { 'If-Match': `"${version}"` }),
      await gym.call('POST', `/api/v1/payment-methods/${paymentMethodId}/deactivate`, {}, { 'If-Match': `"${version}"` }),
      await gym.enroll({ clientId: gym.client(), branchId: gym.branchId, planId: gym.planId, paymentMethodId, amount: 170000 }),
    ];
    for (const res of edits) expect([res.status, res.body.type]).toEqual([422, expect.stringMatching(/payment-method-not-active$/)]);
    expect((await gym.call('POST', '/api/v1/payment-methods', { name: 'Pago en línea' })).status).toBe(201);
  });
});
