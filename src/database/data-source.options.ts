import { join } from 'node:path';
import type { DataSourceOptions } from 'typeorm';
import { SnakeNamingStrategy } from './snake-naming.strategy';

/**
 * One definition of how this service talks to its database, shared by the
 * runtime data source and the migration runner.
 *
 * - The schema belongs to the migrations: never synchronized, never migrated at start.
 * - No `CREATE EXTENSION` on connect: the application role may not, and the
 *   schema needs none it does not already create.
 * - An idle client erroring (database restarted) is not a crash; the pool
 *   discards it and the next checkout reconnects.
 */
export function dataSourceOptions(url: string, overrides: Partial<DataSourceOptions> = {}): DataSourceOptions {
  return {
    type: 'postgres',
    url,
    entities: [join(__dirname, '..', '**', '*.entity.{ts,js}')],
    namingStrategy: new SnakeNamingStrategy(),
    synchronize: false,
    migrationsRun: false,
    installExtensions: false,
    poolSize: 10,
    poolErrorHandler: () => undefined,
    logging: false,
    ...overrides,
  } as DataSourceOptions;
}
