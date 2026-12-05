import { Module, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AppConfig } from '../config/app-config';
import { DatabaseModule } from '../database/database.module';
import { ObservabilityModule } from '../observability/observability.module';
import { BrokerService } from './broker.service';
import { OutboxService } from './outbox.service';
import { RelayService } from './relay.service';

/** The broker connection, the outbox writer and its relay, once per process; stopped before the data source closes. */
@Module({
  imports: [ObservabilityModule, DatabaseModule],
  providers: [
    {
      provide: BrokerService,
      inject: [ConfigService],
      useFactory: (config: ConfigService<AppConfig, true>) => new BrokerService(config.get('BROKER_URL', { infer: true })),
    },
    RelayService,
    OutboxService,
  ],
  exports: [BrokerService, RelayService, OutboxService],
})
export class MessagingModule implements OnApplicationBootstrap, OnModuleDestroy {
  constructor(
    private readonly broker: BrokerService,
    private readonly relay: RelayService,
    private readonly config: ConfigService<AppConfig, true>,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.broker.start();
    this.relay.start(this.config.get('RELAY_INTERVAL_MS', { infer: true }));
  }

  async onModuleDestroy(): Promise<void> {
    this.relay.stop();
    await this.broker.stop();
  }
}
