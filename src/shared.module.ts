import { type DynamicModule, type INestApplicationContext, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CatalogClient } from './clients/catalog.client';
import { OrganizationClient } from './clients/organization.client';
import { PeopleClient } from './clients/people.client';
import { OutboxService } from './messaging/outbox.service';
import { TenantTransaction } from './database/tenant-transaction.service';
import { Metrics } from './observability/metrics';
import { Keys } from './security/keys.service';

/** What feature modules may inject from the core. */
const SHARED = [ConfigService, Metrics, Keys, PeopleClient, OrganizationClient, CatalogClient, OutboxService, TenantTransaction];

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
