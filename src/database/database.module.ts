import { Module, type OnApplicationShutdown, type OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AppConfig } from '../config/app-config';
import { closeDatabase, openDatabase } from './db';

/**
 * Owns the pool's lifetime. Opening it connects nothing, so the service starts
 * with its database down. It closes after every `onModuleDestroy`, so the relay
 * and the scheduler have stopped first.
 */
@Module({})
export class DatabaseModule implements OnModuleInit, OnApplicationShutdown {
  constructor(private readonly config: ConfigService<AppConfig, true>) {}

  onModuleInit(): void {
    openDatabase(this.config.get('DATABASE_URL', { infer: true }));
  }

  onApplicationShutdown(): Promise<void> {
    return closeDatabase();
  }
}
