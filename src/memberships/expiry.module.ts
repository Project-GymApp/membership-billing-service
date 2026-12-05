import { Module, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AppConfig } from '../config/app-config';
import { DatabaseModule } from '../database/database.module';
import { MessagingModule } from '../messaging/messaging.module';
import { ObservabilityModule } from '../observability/observability.module';
import { ExpirySweeper } from './expiry.sweeper';
import { MembershipRecords } from './membership-records.service';

/** The sweeper, once per process, in the core; stopped before the data source closes. */
@Module({ imports: [ObservabilityModule, DatabaseModule, MessagingModule], providers: [ExpirySweeper, MembershipRecords], exports: [ExpirySweeper] })
export class ExpiryModule implements OnApplicationBootstrap, OnModuleDestroy {
  constructor(
    private readonly sweeper: ExpirySweeper,
    private readonly config: ConfigService<AppConfig, true>,
  ) {}

  onApplicationBootstrap(): void {
    this.sweeper.start(this.config.get('EXPIRY_INTERVAL_MS', { infer: true }));
  }

  onModuleDestroy(): void {
    this.sweeper.stop();
  }
}
