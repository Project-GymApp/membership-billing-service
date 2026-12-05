import { type DynamicModule, Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ClientsModule } from './clients/clients.module';
import { loadConfig } from './config/app-config';
import { DatabaseModule } from './database/database.module';
import { ExpiryModule } from './memberships/expiry.module';
import { MessagingModule } from './messaging/messaging.module';
import { ObservabilityModule } from './observability/observability.module';
import { Keys } from './security/keys.service';

/**
 * Everything the two listeners share, built once: the
 * configuration, the data source, Auth's key set, this service's own service-token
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
        ClientsModule,
        ExpiryModule,
      ],
      providers: [Keys],
      exports: [Keys],
    };
  }
}

