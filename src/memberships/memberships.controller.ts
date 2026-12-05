import { Body, Controller, Get, Headers, HttpCode, Param, ParseUUIDPipe, Post, Put, Query, Req, Res } from '@nestjs/common';
import type { Response } from 'express';
import { etag, ifMatch } from '../common/concurrency';
import { RequiresPermission } from '../common/decorators/requires-permission.decorator';
import type { AuthenticatedRequest } from '../common/interfaces/session.interface';
import { EndMembershipDto } from './dto/end-membership.dto';
import { EndingQueryDto } from './dto/ending-query.dto';
import { SetBranchesDto } from './dto/set-branches.dto';
import type { MembershipView } from './interfaces/membership-view.interface';
import { MembershipsService } from './memberships.service';

/** Memberships on the staff API. */
@Controller('api/v1')
export class MembershipsController {
  constructor(private readonly memberships: MembershipsService) {}

  @Get('clients/:clientId/memberships')
  @RequiresPermission('memberships.read')
  forClient(@Param('clientId', ParseUUIDPipe) clientId: string, @Req() req: AuthenticatedRequest) {
    return this.memberships.forClient(req.auth, clientId);
  }

  @Get('memberships')
  @RequiresPermission('memberships.read')
  ending(@Query() q: EndingQueryDto, @Req() req: AuthenticatedRequest) {
    return this.memberships.ending(req.auth, q);
  }

  @Get('memberships/:id')
  @RequiresPermission('memberships.read')
  async get(@Param('id', ParseUUIDPipe) id: string, @Req() req: AuthenticatedRequest, @Res({ passthrough: true }) res: Response) {
    return tagged(res, await this.memberships.get(req.auth, id));
  }

  @Put('memberships/:id/branches')
  @RequiresPermission('memberships.write')
  async setBranches(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SetBranchesDto,
    @Headers('if-match') match: string | undefined,
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: Response,
  ) {
    return tagged(res, await this.memberships.setBranches(req.auth, id, ifMatch(match), dto));
  }

  @Post('memberships/:id/end')
  @HttpCode(200)
  @RequiresPermission('memberships.write')
  async end(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: EndMembershipDto,
    @Headers('if-match') match: string | undefined,
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: Response,
  ) {
    return tagged(res, await this.memberships.end(req.auth, id, ifMatch(match), dto));
  }
}

function tagged(res: Response, v: MembershipView): MembershipView {
  res.setHeader('ETag', etag(v.version));
  return v;
}
