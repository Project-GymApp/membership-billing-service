import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query, Req } from '@nestjs/common';
import { RequiresPermission } from '../common/decorators/requires-permission.decorator';
import type { AuthenticatedRequest } from '../common/interfaces/session.interface';
import { ResolutionDto } from './dto/resolution.dto';
import { UnsoldQueryDto } from './dto/unsold-query.dto';
import { UnsoldPaymentsService } from './unsold-payments.service';

@Controller('api/v1/online-payments')
@RequiresPermission('payments.read')
export class UnsoldPaymentsController {
  constructor(private readonly unsold: UnsoldPaymentsService) {}

  @Get()
  list(@Query() q: UnsoldQueryDto, @Req() req: AuthenticatedRequest) {
    return this.unsold.list(req.auth, q);
  }

  @Post(':id/resolve')
  @HttpCode(204)
  resolve(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ResolutionDto, @Req() req: AuthenticatedRequest): Promise<void> {
    return this.unsold.resolve(req.auth, id, dto.resolution);
  }
}
