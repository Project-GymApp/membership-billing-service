import { type DynamicModule, Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ClientsModule } from './clients/clients.module';
import { loadConfig } from './config/app-config';
import { DatabaseModule } from './database/database.module';
import { ExpiryModule } from './memberships/expiry.module';
import { MessagingModule } from './messaging/messaging.module';
import { ObservabilityModule } from './observability/observability.module';
import { CompletionModule } from './online-payments/completion.module';
import { Keys } from './security/keys.service';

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
        CompletionModule,
      ],
      providers: [Keys],
      exports: [Keys],
    };
  }
}

