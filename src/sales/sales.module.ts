import { Module } from '@nestjs/common';
import { IdempotencyService } from './idempotency.service';
import { SalesController } from './sales.controller';
import { SalesService } from './sales.service';

@Module({ controllers: [SalesController], providers: [SalesService, IdempotencyService] })
export class SalesModule {}
