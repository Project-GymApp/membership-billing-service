import { Body, Controller, Delete, Get, HttpCode, Post, Query, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { ClientSessionGuard } from '../common/guards/client-session.guard';
import type { ClientSession } from '../common/interfaces/client-session.interface';
import { OrderChoiceDto } from './dto/order-choice.dto';
import { PlaceOrderDto } from './dto/place-order.dto';
import { OrdersService } from './orders.service';

type ClientRequest = Request & { client: ClientSession };

@Controller('api/v1/me/order')
@UseGuards(ClientSessionGuard)
export class MeOrderController {
  constructor(private readonly orders: OrdersService) {}

  @Get('figures')
  figures(@Req() req: ClientRequest, @Query() choice: OrderChoiceDto) {
    return this.orders.figures(req.client, choice);
  }

  @Get()
  async current(@Req() req: ClientRequest) {
    return { order: await this.orders.current(req.client) };
  }

  @Post()
  place(@Req() req: ClientRequest, @Body() dto: PlaceOrderDto) {
    return this.orders.place(req.client, dto);
  }

  @Delete()
  @HttpCode(204)
  drop(@Req() req: ClientRequest): Promise<void> {
    return this.orders.drop(req.client);
  }
}
