import { type DynamicModule, Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Dependencies } from './clients/dependencies';
import { ServiceTokenClient } from './clients/service-token.client';
import { loadConfig } from './config/app-config';
import { DatabaseModule } from './database/database.module';
import { ExpiryModule } from './memberships/expiry.sweeper';
import { MessagingModule } from './messaging/messaging.module';
import { ObservabilityModule } from './observability/observability.module';
import { Keys } from './security/keys.service';

/**
 * Everything the two listeners share, built once: the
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

