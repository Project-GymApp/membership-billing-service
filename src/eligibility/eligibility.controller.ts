import { Controller, Get, Param, ParseUUIDPipe, Req } from '@nestjs/common';
import { RequiresServiceScope } from '../common/decorators/requires-service-scope.decorator';
import type { ServiceRequest } from '../common/interfaces/service-request.interface';
import { EligibilityService } from './eligibility.service';

@Controller('internal/v1')
export class EligibilityController {
  constructor(private readonly eligibility: EligibilityService) {}

  @Get('clients/:clientId/booking-eligibility')
  @RequiresServiceScope('billing:booking-eligibility')
  forClient(@Param('clientId', ParseUUIDPipe) clientId: string, @Req() req: ServiceRequest) {
    return this.eligibility.forClient(req.tenantId!, clientId);
  }
}
