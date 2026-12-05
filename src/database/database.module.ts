import { Module, type OnApplicationShutdown, type OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import type { AppConfig } from '../config/app-config';
import { Logger } from '../observability/logging';
import { dataSourceOptions } from './data-source.options';
import { closeDatabase, openDatabase } from './db';
import { TenantTransaction } from './tenant-transaction.service';

const FIRST_RETRY_MS = 1000;
const MAX_RETRY_MS = 30_000;

/**
 * Owns the data source's lifetime. The service starts with its
 * database down: one attempt is made before the listeners open, and if it fails
 * the attempts continue in the background, backing off to 30 s, until the
 * database answers. Readiness reports it down meanwhile. Once connected, a
 * database restart is the pool's business. The data source closes
 * after every `onModuleDestroy`, so the relay and the expiry sweeper have stopped first.
 *
 * Only TenantTransaction leaves this module.
 */
@Module({
  providers: [
    {
      provide: DataSource,
      inject: [ConfigService],
      useFactory: (config: ConfigService<AppConfig, true>) => new DataSource(dataSourceOptions(config.get('DATABASE_URL', { infer: true }))),
    },
    TenantTransaction,
  ],
  exports: [TenantTransaction],
})
export class DatabaseModule implements OnModuleInit, OnApplicationShutdown {
  private readonly log = new Logger('database');
  private retry?: NodeJS.Timeout;
  private stopped = false;

  constructor(
    private readonly dataSource: DataSource,
    private readonly config: ConfigService<AppConfig, true>,
  ) {}

  async onModuleInit(): Promise<void> {
    // TODO(011 T046): the pg pool goes once every caller is on TenantTransaction.
    openDatabase(this.config.get('DATABASE_URL', { infer: true }));
    await this.connect(FIRST_RETRY_MS);
  }

  async onApplicationShutdown(): Promise<void> {
    this.stopped = true;
    clearTimeout(this.retry);
    if (this.dataSource.isInitialized) await this.dataSource.destroy();
    await closeDatabase();
  }

  private async connect(nextDelay: number): Promise<void> {
    if (this.stopped) return;
    try {
      await this.dataSource.initialize();
      // Shut down while connecting: close what was just opened.
      if (this.stopped) await this.dataSource.destroy();
    } catch {
      this.log.warn('database unreachable, retrying', { detail: `${nextDelay} ms` });
      this.retry = setTimeout(() => void this.connect(Math.min(nextDelay * 2, MAX_RETRY_MS)), nextDelay);
      this.retry.unref();
    }
  }
}
