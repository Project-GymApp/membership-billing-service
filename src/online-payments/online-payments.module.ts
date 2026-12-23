import { Module } from '@nestjs/common';
import { OrderRecords } from '../orders/order-records.service';
import { AnnouncementsService } from './announcements.service';
import { PaymentPartController } from './payment-part.controller';
import { UnsoldPaymentsController } from './unsold-payments.controller';
import { UnsoldPaymentsService } from './unsold-payments.service';

@Module({ controllers: [PaymentPartController, UnsoldPaymentsController], providers: [AnnouncementsService, UnsoldPaymentsService, OrderRecords] })
export class OnlinePaymentsModule {}
