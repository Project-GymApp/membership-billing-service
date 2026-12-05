import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query, Req } from '@nestjs/common';
import { RequiresPermission } from '../common/decorators/requires-permission.decorator';
import type { AuthenticatedRequest } from '../common/interfaces/session.interface';
import { ChargesService } from './charges.service';
import { ChargesQueryDto } from './dto/charges-query.dto';
import { PaymentsQueryDto } from './dto/payments-query.dto';
import { VoidChargeDto } from './dto/void-charge.dto';

/** Charges, payments and receipts on the staff API. */
@Controller('api/v1')
export class ChargesController {
  constructor(private readonly charges: ChargesService) {}

  @Get('charges')
  @RequiresPermission('payments.read')
  list(@Query() q: ChargesQueryDto, @Req() req: AuthenticatedRequest) {
    return this.charges.charges(req.auth, q);
  }

  @Get('clients/:clientId/charges')
  @RequiresPermission('payments.read')
  forClient(@Param('clientId', ParseUUIDPipe) clientId: string, @Query() q: ChargesQueryDto, @Req() req: AuthenticatedRequest) {
    return this.charges.charges(req.auth, { ...q, clientId });
  }

  @Post('charges/:id/void')
  @HttpCode(200)
  @RequiresPermission('memberships.write')
  void(@Param('id', ParseUUIDPipe) id: string, @Body() dto: VoidChargeDto, @Req() req: AuthenticatedRequest) {
    return this.charges.void(req.auth, id, dto);
  }

  @Get('payments')
  @RequiresPermission('payments.read')
  payments(@Query() q: PaymentsQueryDto, @Req() req: AuthenticatedRequest) {
    return this.charges.payments(req.auth, q);
  }

  @Get('clients/:clientId/payments')
  @RequiresPermission('payments.read')
  clientPayments(@Param('clientId', ParseUUIDPipe) clientId: string, @Query() q: PaymentsQueryDto, @Req() req: AuthenticatedRequest) {
    return this.charges.payments(req.auth, { ...q, clientId });
  }

  @Get('payments/:id')
  @RequiresPermission('payments.read')
  payment(@Param('id', ParseUUIDPipe) id: string, @Req() req: AuthenticatedRequest) {
    return this.charges.payment(req.auth, id);
  }

  @Get('payments/:id/receipt')
  @RequiresPermission('payments.read')
  receipt(@Param('id', ParseUUIDPipe) id: string, @Req() req: AuthenticatedRequest) {
    return this.charges.receipt(req.auth, id);
  }
}
