import { Controller, Get, Query, Req } from '@nestjs/common';
import { RequiresPermission } from '../common/decorators/requires-permission.decorator';
import type { AuthenticatedRequest } from '../common/interfaces/session.interface';
import { OrdersQueryDto } from './dto/orders-query.dto';
import { OrdersService } from './orders.service';

@Controller('api/v1/orders')
export class StaffOrdersController {
  constructor(private readonly orders: OrdersService) {}

  @Get()
  @RequiresPermission('clients.read', 'sales.write')
  open(@Query() q: OrdersQueryDto, @Req() req: AuthenticatedRequest) {
    return this.orders.openOf(req.auth.tenantId, q.clientIds);
  }
}
