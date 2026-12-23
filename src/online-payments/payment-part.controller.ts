import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Put, Req } from '@nestjs/common';
import { RequiresServiceScope } from '../common/decorators/requires-service-scope.decorator';
import type { ServiceRequest } from '../common/interfaces/service-request.interface';
import { AnnouncementsService } from './announcements.service';
import { AnnouncedPaymentParams } from './dto/announced-payment.params';
import { AnnouncementDto } from './dto/announcement.dto';
import { GymConnectionDto } from './dto/gym-connection.dto';

@Controller('internal/v1')
export class PaymentPartController {
  constructor(private readonly announcements: AnnouncementsService) {}

  @Get('orders/:orderId')
  @RequiresServiceScope('billing:order-read')
  order(@Param('orderId', ParseUUIDPipe) orderId: string, @Req() req: ServiceRequest) {
    return this.announcements.order(req.tenantId!, orderId);
  }

  @Put('orders/:orderId/payments/:reference')
  @RequiresServiceScope('billing:payment-announce')
  announce(@Param() p: AnnouncedPaymentParams, @Body() dto: AnnouncementDto, @Req() req: ServiceRequest) {
    return this.announcements.announce(req.tenantId!, p.orderId, p.reference, dto);
  }

  @Put('online-payment')
  @HttpCode(204)
  @RequiresServiceScope('billing:gym-connect')
  connect(@Body() dto: GymConnectionDto, @Req() req: ServiceRequest): Promise<void> {
    return this.announcements.connect(req.tenantId!, dto);
  }
}
