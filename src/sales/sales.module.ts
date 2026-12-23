import { Module } from '@nestjs/common';
import { MembershipRecords } from '../memberships/membership-records.service';
import { IdempotencyService } from './idempotency.service';
import { SaleFacts } from './sale-facts.service';
import { SaleRecords } from './sale-records.service';
import { OrderRecords } from '../orders/order-records.service';
import { SalesController } from './sales.controller';
import { SalesService } from './sales.service';

@Module({ controllers: [SalesController], providers: [SalesService, SaleFacts, IdempotencyService, MembershipRecords, SaleRecords, OrderRecords] })
export class SalesModule {}
