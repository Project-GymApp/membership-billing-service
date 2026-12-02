import { Module, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AppConfig } from '../config/app-config';
import { ObservabilityModule } from '../observability/observability.module';
import { Broker } from './broker';
import { Relay } from './relay';

/** The broker connection and the outbox relay, once per process; stopped before the pool closes. */
@Module({
  imports: [ObservabilityModule],
  providers: [
    {
      provide: Broker,
      inject: [ConfigService],
      useFactory: (config: ConfigService<AppConfig, true>) => new Broker(config.get('BROKER_URL', { infer: true })),
    },
    Relay,
  ],
  exports: [Broker, Relay],
})
export class MessagingModule implements OnApplicationBootstrap, OnModuleDestroy {
  constructor(
    private readonly broker: Broker,
    private readonly relay: Relay,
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
