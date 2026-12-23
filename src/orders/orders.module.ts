import { Module } from '@nestjs/common';
import { MeOrderController } from './me-order.controller';
import { OrderRecords } from './order-records.service';
import { OrdersService } from './orders.service';
import { StaffOrdersController } from './staff-orders.controller';

@Module({ controllers: [MeOrderController, StaffOrdersController], providers: [OrdersService, OrderRecords] })
export class OrdersModule {}
