import { Module, type OnApplicationShutdown, type OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import type { AppConfig } from '../config/app-config';
import { Logger } from '../observability/logging';
import { dataSourceOptions } from './data-source.options';
import { TenantTransaction } from './tenant-transaction.service';

const FIRST_RETRY_MS = 1000;
const MAX_RETRY_MS = 30_000;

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

  constructor(private readonly dataSource: DataSource) {}

  async onModuleInit(): Promise<void> {
    await this.connect(FIRST_RETRY_MS);
  }

  async onApplicationShutdown(): Promise<void> {
    this.stopped = true;
    clearTimeout(this.retry);
    if (this.dataSource.isInitialized) await this.dataSource.destroy();
  }

  private async connect(nextDelay: number): Promise<void> {
    if (this.stopped) return;
    try {
      await this.dataSource.initialize();
      if (this.stopped) await this.dataSource.destroy();
    } catch {
      this.log.warn('database unreachable, retrying', { detail: `${nextDelay} ms` });
      this.retry = setTimeout(() => void this.connect(Math.min(nextDelay * 2, MAX_RETRY_MS)), nextDelay);
      this.retry.unref();
    }
  }
}
