import { Module } from '@nestjs/common';
import { ChargesModule } from '../charges/charges.module';
import { MembershipsModule } from '../memberships/memberships.module';
import { MeController } from './me.controller';
import { MeService } from './me.service';

@Module({ imports: [MembershipsModule, ChargesModule], controllers: [MeController], providers: [MeService] })
export class MeModule {}
