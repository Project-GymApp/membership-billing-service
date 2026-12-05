import { Body, Controller, Get, Headers, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query, Req, Res } from '@nestjs/common';
import type { Response } from 'express';
import { etag, ifMatch } from '../common/concurrency';
import { RequiresPermission } from '../common/decorators/requires-permission.decorator';
import type { AuthenticatedRequest } from '../common/interfaces/session.interface';
import { CreatePaymentMethodDto } from './dto/create-payment-method.dto';
import { ListPaymentMethodsDto } from './dto/list-payment-methods.dto';
import { UpdatePaymentMethodDto } from './dto/update-payment-method.dto';
import type { PaymentMethodView } from './interfaces/payment-method-view.interface';
import { PaymentMethodsService } from './payment-methods.service';

/** Payment methods on the staff API. */
@Controller('api/v1/payment-methods')
export class PaymentMethodsController {
  constructor(private readonly methods: PaymentMethodsService) {}

  @Get()
  @RequiresPermission('sales.write', 'payments.read', 'payment_methods.write')
  list(@Query() q: ListPaymentMethodsDto, @Req() req: AuthenticatedRequest) {
    return this.methods.list(req.auth, q);
  }

  @Get(':id')
  @RequiresPermission('sales.write', 'payments.read', 'payment_methods.write')
  async get(@Param('id', ParseUUIDPipe) id: string, @Req() req: AuthenticatedRequest, @Res({ passthrough: true }) res: Response) {
    return tagged(res, await this.methods.get(req.auth, id));
  }

  @Post()
  @RequiresPermission('payment_methods.write')
  async create(@Body() dto: CreatePaymentMethodDto, @Req() req: AuthenticatedRequest, @Res({ passthrough: true }) res: Response) {
    return tagged(res, await this.methods.create(req.auth, dto));
  }

  @Patch(':id')
  @RequiresPermission('payment_methods.write')
  async update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdatePaymentMethodDto,
    @Headers('if-match') match: string | undefined,
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: Response,
  ) {
    return tagged(res, await this.methods.update(req.auth, id, ifMatch(match), dto));
  }

  @Post(':id/deactivate')
  @HttpCode(200)
  @RequiresPermission('payment_methods.write')
  async deactivate(@Param('id', ParseUUIDPipe) id: string, @Headers('if-match') match: string | undefined, @Req() req: AuthenticatedRequest, @Res({ passthrough: true }) res: Response) {
    return tagged(res, await this.methods.setStatus(req.auth, id, ifMatch(match), 'INACTIVE'));
  }

  @Post(':id/reactivate')
  @HttpCode(200)
  @RequiresPermission('payment_methods.write')
  async reactivate(@Param('id', ParseUUIDPipe) id: string, @Headers('if-match') match: string | undefined, @Req() req: AuthenticatedRequest, @Res({ passthrough: true }) res: Response) {
    return tagged(res, await this.methods.setStatus(req.auth, id, ifMatch(match), 'ACTIVE'));
  }
}

function tagged(res: Response, v: PaymentMethodView): PaymentMethodView {
  res.setHeader('ETag', etag(v.version));
  return v;
}
