import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from 'pg';

/**
 * Applies migrations/NNN_*.sql in order as the owner role, each file in one
 * transaction, recording versions in `schema_migrations` (research R-002).
 * Forward only. Table and policy live in the same file.
 *
 * The application role's password reaches migration 001 as a session setting
 * (`virtue.app_password`), passed as a bound parameter - never spliced into SQL.
 */
const DIR = join(__dirname, '..', '..', 'migrations');

export async function migrate(ownerUrl: string, appPassword: string): Promise<string[]> {
  const client = new Client({ connectionString: ownerUrl });
  await client.connect();
  const applied: string[] = [];
  try {
    await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      version    varchar(255) PRIMARY KEY,
      applied_at timestamptz  NOT NULL DEFAULT now()
    )`);
    await client.query("SELECT set_config('virtue.app_password', $1, false)", [appPassword]);

    const done = new Set(
      (await client.query<{ version: string }>('SELECT version FROM schema_migrations')).rows.map((r) => r.version),
    );
    const files = readdirSync(DIR)
      .filter((f) => /^\d{3}_.+\.sql$/.test(f))
      .sort();

    for (const file of files) {
      if (done.has(file)) continue;
      await client.query('BEGIN');
      try {
        await client.query(readFileSync(join(DIR, file), 'utf8'));
        await client.query('INSERT INTO schema_migrations (version) VALUES ($1)', [file]);
        await client.query('COMMIT');
        applied.push(file);
      } catch (err) {
        await client.query('ROLLBACK');
        throw new Error(`migration ${file} failed: ${(err as Error).message}`);
      }
    }
    return applied;
  } finally {
    await client.end();
  }
}

if (require.main === module) {
  // A local .env, for development; variables already set always win.
  if (existsSync('.env')) process.loadEnvFile('.env');
  const owner = process.env.MIGRATION_DATABASE_URL;
  const app = process.env.DATABASE_URL;
  if (!owner || !app) {
    console.error('MIGRATION_DATABASE_URL and DATABASE_URL are required');
    process.exit(1);
  }
  // The app role's password is the one the service will connect with.
  const appPassword = decodeURIComponent(new URL(app).password);
  migrate(owner, appPassword).then(
    (applied) => console.log(applied.length ? `applied ${applied.join(', ')}` : 'up to date'),
    (err: Error) => {
      console.error(err.message);
      process.exit(1);
    },
  );
}
