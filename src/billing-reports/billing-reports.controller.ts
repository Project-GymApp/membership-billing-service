import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query, Req } from '@nestjs/common';
import { RequiresServiceScope } from '../common/decorators/requires-service-scope.decorator';
import type { ServiceRequest } from '../common/interfaces/service-request.interface';
import { BillingReportsService } from './billing-reports.service';
import { ClientIdsDto } from './dto/client-ids.dto';
import { ExpiringDto } from './dto/expiring.dto';
import { MovementsDto } from './dto/movements.dto';
import { OutstandingDto } from './dto/outstanding.dto';
import { PageDto } from './dto/page.dto';
import { PeriodDto } from './dto/period.dto';
import { RevenueDto } from './dto/revenue.dto';

/** The internal API Reporting calls. */
@Controller('internal/v1')
export class BillingReportsController {
  constructor(private readonly reports: BillingReportsService) {}

  @Get('clients/:clientId/memberships')
  @RequiresServiceScope('billing:client-memberships')
  clientMemberships(@Param('clientId', ParseUUIDPipe) clientId: string, @Query() q: PageDto, @Req() req: ServiceRequest) {
    return this.reports.clientMemberships(req.tenantId!, clientId, q);
  }

  @Get('memberships/expiring')
  @RequiresServiceScope('billing:expiring-memberships')
  expiring(@Query() q: ExpiringDto, @Req() req: ServiceRequest) {
    return this.reports.expiring(req.tenantId!, q);
  }

  @Get('payments')
  @RequiresServiceScope('billing:payments')
  payments(@Query() q: PeriodDto, @Req() req: ServiceRequest) {
    return this.reports.payments(req.tenantId!, q);
  }

  @Get('charges/outstanding')
  @RequiresServiceScope('billing:payments')
  outstanding(@Query() q: OutstandingDto, @Req() req: ServiceRequest) {
    return this.reports.outstanding(req.tenantId!, q);
  }

  @Get('enrollments')
  @RequiresServiceScope('billing:enrollments')
  enrollments(@Query() q: PeriodDto, @Req() req: ServiceRequest) {
    return this.reports.enrollments(req.tenantId!, q);
  }

  @Get('memberships/movements')
  @RequiresServiceScope('billing:movements')
  movements(@Query() q: MovementsDto, @Req() req: ServiceRequest) {
    return this.reports.movements(req.tenantId!, q);
  }

  @Post('clients/active-memberships')
  @HttpCode(200)
  @RequiresServiceScope('billing:client-memberships')
  activeMemberships(@Body() q: ClientIdsDto, @Req() req: ServiceRequest) {
    return this.reports.activeMemberships(req.tenantId!, q);
  }

  @Get('revenue/summary')
  @RequiresServiceScope('billing:payments')
  revenue(@Query() q: RevenueDto, @Req() req: ServiceRequest) {
    return this.reports.revenue(req.tenantId!, q);
  }
}
