import { randomUUID } from 'node:crypto';
import type { Client } from 'pg';
import { appUrl, inTenant, ownerUrl, rawClient } from '../support/db';

/**
 * The platform's isolation guarantees, ported by name and run as
 * billing_app through a raw client, so they cannot depend on application code.
 */
const TENANT_TABLES = [
  'charges', 'enrollments', 'idempotency_keys', 'membership_branches',
  'membership_included_activities', 'memberships', 'payment_methods', 'payments', 'quotes', 'receipt_counters',
];
const UNTENANTED = ['expiry_schedule', 'migrations', 'outbox'];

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
    // A quote is updated only to mark it used.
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
});
