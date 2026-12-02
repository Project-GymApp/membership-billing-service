import { type DynamicModule, type INestApplicationContext, Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { Dependencies } from './clients/dependencies';
import { ServiceTokenClient } from './clients/service-token.client';
import { loadConfig } from './config/app-config';
import { DatabaseModule } from './database/database.module';
import { ExpiryModule } from './memberships/expiry.sweeper';
import { MessagingModule } from './messaging/messaging.module';
import { Metrics } from './observability/metrics';
import { ObservabilityModule } from './observability/observability.module';
import { Keys } from './security/keys';

/**
 * Everything the two listeners share, built once (as 004-007): the
 * configuration, the pool, Auth's key set, this service's own service-token
 * client and the clients of People, Organization and Catalog, the broker, the
 * relay, the expiry sweeper and the metrics registry. Configuration is
 * validated from `env` alone and never written back into process.env.
 */
@Module({})
export class CoreModule {
  static forRoot(env: NodeJS.ProcessEnv = process.env): DynamicModule {
    return {
      module: CoreModule,
      imports: [
        ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true, skipProcessEnv: true, load: [() => ({ ...loadConfig(env) })] }),
        ObservabilityModule,
        DatabaseModule,
        MessagingModule,
        ExpiryModule,
      ],
      providers: [Keys, ServiceTokenClient, Dependencies],
      exports: [Keys, ServiceTokenClient, Dependencies],
    };
  }
}

/** What feature modules may inject from the core. */
const SHARED = [ConfigService, Metrics, Keys, Dependencies];

@Module({})
export class SharedModule {
  static from(core: INestApplicationContext): DynamicModule {
    return {
      module: SharedModule,
      global: true,
      providers: SHARED.map((token) => ({ provide: token, useValue: core.get(token, { strict: false }) })),
      exports: SHARED,
    };
  }
}
