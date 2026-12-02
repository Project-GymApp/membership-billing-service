import { asOwner } from '../support/db';
import { Gym } from '../support/gym';
import { RunningService } from '../support/service';

/**
 * US1 AS-3, SC-002, SC-003: a failure at any write inside the enrollment's
 * transaction leaves nothing - no row in any table, no announcement. The
 * failure is injected by a trigger that refuses this gym's row in one table.
 */
const TABLES = ['idempotency_keys', 'enrollments', 'memberships', 'membership_branches', 'expiry_schedule', 'receipt_counters', 'payments', 'charges', 'outbox'];
const ALL = [...TABLES];

describe('enrollment atomicity', () => {
  let service: RunningService;
  beforeAll(async () => {
    service = await RunningService.start();
    await asOwner(`CREATE OR REPLACE FUNCTION test_refuse() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.tenant_id::text = TG_ARGV[0] THEN RAISE EXCEPTION 'injected failure'; END IF;
        RETURN NEW;
      END $$`);
  });
  afterAll(() => service.stop());

  it.each(TABLES)('a failure writing %s leaves nothing at all', async (table) => {
    const gym = await Gym.ready(service);
    const clientId = gym.client();
    const trigger = `test_refuse_${table}`;
    await asOwner(`CREATE TRIGGER ${trigger} BEFORE INSERT OR UPDATE ON ${table} FOR EACH ROW EXECUTE FUNCTION test_refuse('${gym.tenantId}')`);
    try {
      const res = await gym.enroll({ clientId, branchId: gym.branchId, planId: gym.planId, paymentMethodId: gym.methodId, amount: 170000 });
      expect(res.status).toBe(500);
    } finally {
      await asOwner(`DROP TRIGGER ${trigger} ON ${table}`);
    }
    for (const t of ALL) {
      expect([t, await asOwner(`SELECT 1 FROM ${t} WHERE tenant_id = $1`, [gym.tenantId])]).toEqual([t, []]);
    }
    // And the client can be enrolled once the fault is gone.
    const retry = await gym.enroll({ clientId, branchId: gym.branchId, planId: gym.planId, paymentMethodId: gym.methodId, amount: 170000 });
    expect(retry.status).toBe(201);
  });

  it('never leaves an unpaid charge from an enrollment (SC-003)', async () => {
    const rows = await asOwner(`SELECT 1 FROM charges WHERE origin IN ('ENROLLMENT_FEE', 'MEMBERSHIP') AND status <> 'PAID'`);
    expect(rows).toHaveLength(0);
  });
});
