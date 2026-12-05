import { Module } from '@nestjs/common';
import { MembershipRecords } from '../memberships/membership-records.service';
import { IdempotencyService } from './idempotency.service';
import { SaleFacts } from './sale-facts.service';
import { SalesController } from './sales.controller';
import { SalesService } from './sales.service';

@Module({ controllers: [SalesController], providers: [SalesService, SaleFacts, IdempotencyService, MembershipRecords] })
export class SalesModule {}
