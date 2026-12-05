import { HttpModule } from '@nestjs/axios';
import { Module } from '@nestjs/common';
import { ObservabilityModule } from '../observability/observability.module';
import { CatalogClient } from './catalog.client';
import { OrganizationClient } from './organization.client';
import { PeerCaller } from './peer-caller.service';
import { PeopleClient } from './people.client';
import { ServiceTokenClient } from './service-token.client';

@Module({
  imports: [HttpModule, ObservabilityModule],
  providers: [ServiceTokenClient, PeerCaller, PeopleClient, OrganizationClient, CatalogClient],
  exports: [PeopleClient, OrganizationClient, CatalogClient],
})
export class ClientsModule {}
