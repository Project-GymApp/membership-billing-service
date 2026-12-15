import { Controller, Get, Query, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { ClientSessionGuard } from '../common/guards/client-session.guard';
import type { ClientSession } from '../common/interfaces/client-session.interface';
import { MePaymentsQueryDto } from './dto/me-payments-query.dto';
import { MeService } from './me.service';

type ClientRequest = Request & { client: ClientSession };

/** The client portal's routes (013 contracts/client-api.md): a client session, never a staff one. */
@Controller('api/v1/me')
@UseGuards(ClientSessionGuard)
export class MeController {
  constructor(private readonly me: MeService) {}

  @Get('membership')
  membership(@Req() req: ClientRequest) {
    return this.me.membership(req.client);
  }

  @Get('memberships')
  memberships(@Req() req: ClientRequest) {
    return this.me.history(req.client);
  }

  @Get('charges')
  charges(@Req() req: ClientRequest) {
    return this.me.outstanding(req.client);
  }

  @Get('payments')
  payments(@Req() req: ClientRequest, @Query() q: MePaymentsQueryDto) {
    return this.me.payments(req.client, q.cursor);
  }
}
