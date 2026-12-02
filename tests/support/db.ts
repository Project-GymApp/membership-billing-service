import { Client } from 'pg';

/** Password migration 001 gives `billing_app` in tests. Never a real one. */
export const TEST_APP_PASSWORD = 'app_password_for_tests_only';

export function appUrlFrom(ownerUrl: string): string {
  const url = new URL(ownerUrl);
  url.username = 'billing_app';
  url.password = TEST_APP_PASSWORD;
  return url.toString();
}

export function ownerUrl(): string {
  const url = process.env.TEST_DB_URL;
  if (!url) throw new Error('TEST_DB_URL is not set - global setup did not run');
  return url;
}

export function appUrl(): string {
  return process.env.TEST_APP_DB_URL ?? appUrlFrom(ownerUrl());
}

export async function rawClient(url: string): Promise<Client> {
  const client = new Client({ connectionString: url });
  await client.connect();
  return client;
}

export async function inTenant<T>(client: Client, tenantId: string | null, work: () => Promise<T>): Promise<T> {
  await client.query('BEGIN');
  try {
    if (tenantId) await client.query("SELECT set_config('virtue.tenant_id', $1, true)", [tenantId]);
    const result = await work();
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  }
}

/**
 * Runs `sql` as the owner, filtered explicitly - the test owner may be a
 * superuser, which RLS never binds. Isolation itself is proven as billing_app.
 */
export async function asOwner<R extends Record<string, unknown>>(sql: string, values: unknown[] = []): Promise<R[]> {
  const owner = await rawClient(ownerUrl());
  try {
    return (await owner.query<R>(sql, values)).rows;
  } finally {
    await owner.end();
  }
}

/** The envelopes this service wrote to its outbox for `tenantId`, oldest first. */
export async function outbox(tenantId: string): Promise<Array<Record<string, unknown> & { eventType: string; payload: Record<string, unknown> }>> {
  const rows = await asOwner<{ payload: Record<string, unknown> & { eventType: string; payload: Record<string, unknown> } }>(
    'SELECT payload FROM outbox WHERE tenant_id = $1 ORDER BY occurred_at, id', [tenantId]);
  return rows.map((r) => r.payload);
}
