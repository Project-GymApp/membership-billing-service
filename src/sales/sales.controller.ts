import { Body, Controller, Get, Headers, HttpCode, Param, ParseUUIDPipe, Post, Query, Req, Res } from '@nestjs/common';
import type { Response } from 'express';
import { RequiresPermission } from '../common/decorators/requires-permission.decorator';
import type { AuthenticatedRequest } from '../common/interfaces/session.interface';
import { BranchPlansQueryDto } from './dto/branch-plans-query.dto';
import { EnrollDto } from './dto/enroll.dto';
import { PayDto } from './dto/pay.dto';
import { QuoteDto } from './dto/quote.dto';
import { RenewDto } from './dto/renew.dto';
import { requireKey } from './idempotency.service';
import type { Stored } from './interfaces/stored-answer.interface';
import { SaleFacts } from './sale-facts.service';
import { SalesService } from './sales.service';

/** Selling, with `sales.write`; the gym is always the session's. */
@Controller('api/v1')
export class SalesController {
  constructor(
    private readonly sales: SalesService,
    private readonly facts: SaleFacts,
  ) {}

  @Get('branches/:branchId/plans')
  @RequiresPermission('sales.write')
  branchPlans(@Param('branchId', ParseUUIDPipe) branchId: string, @Query() q: BranchPlansQueryDto, @Req() req: AuthenticatedRequest) {
    return this.facts.branchPlans(req.auth, branchId, q.limit, q.cursor);
  }

  @Post('quotes/preview')
  @HttpCode(200)
  @RequiresPermission('sales.write')
  preview(@Body() dto: QuoteDto, @Req() req: AuthenticatedRequest) {
    return this.sales.preview(req.auth, dto);
  }

  @Post('quotes')
  @RequiresPermission('sales.write')
  quote(@Body() dto: QuoteDto, @Req() req: AuthenticatedRequest) {
    return this.sales.quote(req.auth, dto);
  }

  @Post('enrollments')
  @RequiresPermission('sales.write')
  async enroll(@Body() dto: EnrollDto, @Headers('idempotency-key') key: string | undefined, @Req() req: AuthenticatedRequest, @Res({ passthrough: true }) res: Response) {
    return answer(res, await this.sales.enroll(req.auth, dto, requireKey(key)));
  }

  @Post('renewals')
  @RequiresPermission('sales.write')
  async renew(@Body() dto: RenewDto, @Headers('idempotency-key') key: string | undefined, @Req() req: AuthenticatedRequest, @Res({ passthrough: true }) res: Response) {
    return answer(res, await this.sales.renew(req.auth, dto, requireKey(key)));
  }

  @Post('payments')
  @RequiresPermission('sales.write')
  async pay(@Body() dto: PayDto, @Headers('idempotency-key') key: string | undefined, @Req() req: AuthenticatedRequest, @Res({ passthrough: true }) res: Response) {
    return answer(res, await this.sales.pay(req.auth, dto, requireKey(key)));
  }
}

/** A repeated key returns the first answer exactly, status included. */
function answer(res: Response, stored: Stored): unknown {
  res.status(stored.status);
  return stored.body;
}
