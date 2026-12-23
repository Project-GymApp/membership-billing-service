import { randomUUID } from 'node:crypto';
import type { Client } from 'pg';
import { appUrl, inTenant, ownerUrl, rawClient } from '../support/db';

const TENANT_TABLES = [
  'charges', 'enrollments', 'idempotency_keys', 'membership_branches',
  'membership_included_activities', 'memberships', 'online_payment_gyms', 'online_payments', 'orders', 'payment_methods', 'payments', 'quotes', 'receipt_counters',
];
const UNTENANTED = ['expiry_schedule', 'migrations', 'online_payment_work', 'outbox'];

describe('two gyms\' money never meets (US8)', () => {
  let app: Client;
  let owner: Client;
  const gymA = randomUUID();
  const gymB = randomUUID();

  const insertMethod = (c: Client, tenant: string) =>
    c.query(
      `INSERT INTO payment_methods (id, tenant_id, name, name_key) VALUES (gen_random_uuid(), $1, $2::text, lower($2::text))`,
      [tenant, `m-${randomUUID().slice(0, 8)}`],
    );

  beforeAll(async () => {
    app = await rawClient(appUrl());
    owner = await rawClient(ownerUrl());
    await inTenant(app, gymA, () => insertMethod(app, gymA));
    await inTenant(app, gymB, () => insertMethod(app, gymB));
  });

  afterAll(async () => {
    await app.end();
    await owner.end();
  });

  const seen = (tenant: string | null) =>
    inTenant(app, tenant, async () =>
      (await app.query<{ tenant_id: string }>('SELECT DISTINCT tenant_id FROM payment_methods WHERE tenant_id = ANY($1)', [[gymA, gymB]])).rows.map((r) => r.tenant_id));

  it('database role: billing_app is not superuser or BYPASSRLS and owns nothing', async () => {
    const { rows } = await owner.query("SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = 'billing_app'");
    expect(rows[0]).toEqual({ rolsuper: false, rolbypassrls: false });
    const owned = await owner.query("SELECT c.relname FROM pg_class c JOIN pg_roles r ON r.oid = c.relowner WHERE r.rolname = 'billing_app'");
    expect(owned.rows).toEqual([]);
  });

  it('grants: SELECT, INSERT, UPDATE - and DELETE on nothing', async () => {
    const { rows } = await owner.query<{ table_name: string; privilege_type: string }>(
      "SELECT table_name, privilege_type FROM information_schema.role_table_grants WHERE grantee = 'billing_app'");
    expect(rows.filter((r) => r.privilege_type === 'DELETE')).toEqual([]);
    expect([...new Set(rows.map((r) => r.privilege_type))].sort()).toEqual(['INSERT', 'SELECT', 'UPDATE']);
    expect(rows.filter((r) => r.table_name === 'quotes').map((r) => r.privilege_type).sort()).toEqual(['INSERT', 'SELECT']);
    const cols = await owner.query<{ column_name: string }>(
      "SELECT column_name FROM information_schema.column_privileges WHERE grantee = 'billing_app' AND table_name = 'quotes' AND privilege_type = 'UPDATE' ORDER BY 1");
    expect(cols.rows.map((r) => r.column_name)).toEqual(['used_at', 'used_by_id']);
  });

  it('RLS direct / tenant variable required: nothing without a gym, only your own with one', async () => {
    expect(await seen(null)).toEqual([]);
    expect(await seen(gymA)).toEqual([gymA]);
  });

  it('RLS write guard: a row for gym B under gym A is refused', async () => {
    await expect(inTenant(app, gymA, () => insertMethod(app, gymB))).rejects.toThrow(/row-level security/);
  });

  it('schema audit: every tenant table forces RLS; the rest are the known untenanted ones', async () => {
    const { rows } = await owner.query<{ relname: string; rls: boolean; forced: boolean }>(
      `SELECT c.relname, c.relrowsecurity AS rls, c.relforcerowsecurity AS forced
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind = 'r' ORDER BY 1`);
    expect(rows.filter((r) => r.rls && r.forced).map((r) => r.relname)).toEqual(TENANT_TABLES);
    expect(rows.filter((r) => !r.rls).map((r) => r.relname)).toEqual(UNTENANTED);
  });

  it('the expiry schedule holds identifiers and times only - no money, no names', async () => {
    const { rows } = await owner.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'expiry_schedule' ORDER BY ordinal_position`);
    expect(rows.map((r) => r.column_name)).toEqual(['membership_id', 'tenant_id', 'due_at', 'done_at']);
  });

  it('the work of completing payments holds identifiers and times only', async () => {
    const { rows } = await owner.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'online_payment_work' ORDER BY ordinal_position`);
    expect(rows.map((r) => r.column_name)).toEqual(['online_payment_id', 'tenant_id', 'next_attempt_at', 'attempts', 'done_at']);
  });

  describe('online enrollment: what the database refuses (017)', () => {
    const orderSql = `INSERT INTO orders (id, tenant_id, client_id, kind, branch_id, plan_id, terms, enrollment_fee, total, currency, timezone, created_at, holds_until)
      VALUES ($1, $2, $3, 'ENROLLMENT', gen_random_uuid(), gen_random_uuid(), '{}', 0, 100, 'COP', 'UTC', now(), now() + interval '24 hours')`;
    const order = async (clientId: string) => {
      const id = randomUUID();
      await app.query(orderSql, [id, gymA, clientId]);
      return id;
    };
    const payment = async (orderId: string) => {
      const id = randomUUID();
      await app.query(
        `INSERT INTO online_payments (id, tenant_id, order_id, reference, state, amount, currency, approved_at)
         VALUES ($1, $2, $3, gen_random_uuid()::text, 'APPROVED', 100, 'COP', now())`, [id, gymA, orderId]);
      return id;
    };
    const enrollment = (staffId: string | null, orderId: string | null) =>
      app.query(
        `INSERT INTO enrollments (id, tenant_id, client_id, branch_id, enrollment_fee, currency, enrolled_at, created_by_staff_id, order_id)
         VALUES (gen_random_uuid(), $1, gen_random_uuid(), gen_random_uuid(), 0, 'COP', now(), $2, $3)`, [gymA, staffId, orderId]);

    it('a row made by both a staff member and an order, or by neither', async () => {
      await expect(inTenant(app, gymA, async () => enrollment(randomUUID(), await order(randomUUID())))).rejects.toThrow(/enrollments_maker/);
      await expect(inTenant(app, gymA, () => enrollment(null, null))).rejects.toThrow(/enrollments_maker/);
      await inTenant(app, gymA, async () => enrollment(null, await order(randomUUID())));
    });

    it('a second open order of the same client', async () => {
      const clientId = randomUUID();
      await expect(inTenant(app, gymA, async () => { await order(clientId); await order(clientId); })).rejects.toThrow(/orders_one_open/);
    });

    it('a second payment that sold the same order', async () => {
      await expect(inTenant(app, gymA, async () => {
        const id = await order(randomUUID());
        for (const p of [await payment(id), await payment(id)]) await app.query("UPDATE online_payments SET outcome = 'SOLD' WHERE id = $1", [p]);
      })).rejects.toThrow(/online_payments_one_sale/);
    });

    it('an outcome without an approval, and a resolution of a payment that was sold', async () => {
      await expect(inTenant(app, gymA, async () => {
        const id = await payment(await order(randomUUID()));
        await app.query("UPDATE online_payments SET state = 'STARTED', approved_at = NULL, outcome = 'SOLD' WHERE id = $1", [id]);
      })).rejects.toThrow(/online_payments_outcome/);
      await expect(inTenant(app, gymA, async () => {
        const id = await payment(await order(randomUUID()));
        await app.query("UPDATE online_payments SET outcome = 'SOLD', resolved_at = now(), resolved_by_staff_id = $1, resolution = 'x' WHERE id = $2", [gymA, id]);
      })).rejects.toThrow(/online_payments_resolved/);
    });

    it('orders of another gym are not seen', async () => {
      const id = await inTenant(app, gymA, () => order(randomUUID()));
      expect(await inTenant(app, gymB, async () => (await app.query('SELECT 1 FROM orders WHERE id = $1', [id])).rowCount)).toBe(0);
    });
  });
});
