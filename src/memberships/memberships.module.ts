import { Module } from '@nestjs/common';
import { MembershipRecords } from './membership-records.service';
import { MembershipsController } from './memberships.controller';
import { MembershipsService } from './memberships.service';

@Module({ controllers: [MembershipsController], providers: [MembershipsService, MembershipRecords], exports: [MembershipsService] })
export class MembershipsModule {}
