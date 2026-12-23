import { Module, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ClientsModule } from '../clients/clients.module';
import type { AppConfig } from '../config/app-config';
import { DatabaseModule } from '../database/database.module';
import { MembershipRecords } from '../memberships/membership-records.service';
import { MessagingModule } from '../messaging/messaging.module';
import { ObservabilityModule } from '../observability/observability.module';
import { OrderRecords } from '../orders/order-records.service';
import { SaleRecords } from '../sales/sale-records.service';
import { CompletionService } from './completion.service';
import { CompletionWorker } from './completion.worker';

@Module({
  imports: [ObservabilityModule, DatabaseModule, MessagingModule, ClientsModule],
  providers: [CompletionService, CompletionWorker, SaleRecords, MembershipRecords, OrderRecords],
  exports: [CompletionService],
})
export class CompletionModule implements OnApplicationBootstrap, OnModuleDestroy {
  constructor(
    private readonly worker: CompletionWorker,
    private readonly config: ConfigService<AppConfig, true>,
  ) {}

  onApplicationBootstrap(): void {
    this.worker.start(this.config.get('COMPLETION_INTERVAL_MS', { infer: true }));
  }

  onModuleDestroy(): void {
    this.worker.stop();
  }
}
