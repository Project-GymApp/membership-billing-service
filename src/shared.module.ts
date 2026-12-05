import { type DynamicModule, type INestApplicationContext, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Dependencies } from './clients/dependencies';
import { Metrics } from './observability/metrics';
import { Keys } from './security/keys.service';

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
