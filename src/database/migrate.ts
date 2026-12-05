import { existsSync } from 'node:fs';
import { DataSource } from 'typeorm';
import { dataSourceOptions } from './data-source.options';
import { migrations } from './migrations';

/**
 * Applies the TypeORM migrations in `migrations/` as the owner role, each in
 * its own transaction, recording them in TypeORM's `migrations` table.
 * Forward only.
 *
 * The application role's password reaches migration 001 as a bound parameter
 * of a transaction-local setting - never spliced into SQL.
 */
export async function migrate(ownerUrl: string, appPassword: string): Promise<string[]> {
  const dataSource = new DataSource(
    dataSourceOptions(ownerUrl, {
      entities: [],
      migrations: migrations(appPassword),
      migrationsTableName: 'migrations',
      migrationsTransactionMode: 'each',
      poolSize: 1,
    }),
  );
  await dataSource.initialize();
  try {
    const applied = await dataSource.runMigrations({ transaction: 'each' });
    return applied.map((m) => m.name);
  } finally {
    await dataSource.destroy();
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
