import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { JwtPayload } from '../auth/interfaces/jwt-payload.interface';
import { Role } from '../auth/roles/role.enum';
import { Roles } from '../auth/roles/roles.decorator';
import { RolesGuard } from '../auth/roles/roles.guard';
import { ListHrCandidatesUseCase } from './application/list-hr-candidates.use-case';
import { ListHrReportsUseCase } from './application/list-hr-reports.use-case';
import { ListHrMailUseCase } from './application/list-hr-mail.use-case';
import { ListCampaignGroupsUseCase } from './application/list-campaign-groups.use-case';
import { GetHrStatsUseCase } from './application/get-hr-stats.use-case';
import {
  HrCampaignGroupsQueryDto,
  HrCandidatesQueryDto,
  HrMailQueryDto,
  HrReportsQueryDto,
  HrStatsQueryDto,
} from './dto';

/** Organization-wide, server-paginated HR read model. */
@Controller('hr')
@UseGuards(RolesGuard)
@Roles(Role.Recruiter)
export class HrViewsController {
  constructor(
    private readonly listCandidates: ListHrCandidatesUseCase,
    private readonly listReports: ListHrReportsUseCase,
    private readonly listMail: ListHrMailUseCase,
    private readonly listGroups: ListCampaignGroupsUseCase,
    private readonly getStats: GetHrStatsUseCase,
  ) {}

  @Get('candidates')
  candidates(
    @CurrentUser() user: JwtPayload,
    @Query() query: HrCandidatesQueryDto,
  ) {
    return this.listCandidates.execute({
      userId: user.sub,
      organizationId: query.organization_id,
      campaignId: query.campaign_id,
      q: query.q,
      page: query.page,
      pageSize: query.pageSize,
      stage: query.stage,
      invite: query.invite,
      mailed: query.mailed,
      fit: query.fit,
      sort: query.sort,
    });
  }

  @Get('reports')
  reports(@CurrentUser() user: JwtPayload, @Query() query: HrReportsQueryDto) {
    return this.listReports.execute({
      userId: user.sub,
      organizationId: query.organization_id,
      campaignId: query.campaign_id,
      q: query.q,
      page: query.page,
      pageSize: query.pageSize,
      integrityTag: query.integrityTag,
      decision: query.decision,
      reeval: query.reeval,
      fit: query.fit,
      sort: query.sort,
    });
  }

  @Get('mail')
  mail(@CurrentUser() user: JwtPayload, @Query() query: HrMailQueryDto) {
    return this.listMail.execute({
      userId: user.sub,
      organizationId: query.organization_id,
      campaignId: query.campaign_id,
      q: query.q,
      page: query.page,
      pageSize: query.pageSize,
      status: query.status,
    });
  }

  @Get('campaign-groups')
  campaignGroups(
    @CurrentUser() user: JwtPayload,
    @Query() query: HrCampaignGroupsQueryDto,
  ) {
    return this.listGroups.execute({
      userId: user.sub,
      organizationId: query.organization_id,
      scope: query.scope,
      q: query.q,
      page: query.page,
      pageSize: query.pageSize,
      stage: query.stage,
      invite: query.invite,
      mailed: query.mailed,
      integrityTag: query.integrityTag,
      decision: query.decision,
      reeval: query.reeval,
      fit: query.fit,
    });
  }

  @Get('stats')
  stats(@CurrentUser() user: JwtPayload, @Query() query: HrStatsQueryDto) {
    return this.getStats.execute({
      userId: user.sub,
      organizationId: query.organization_id,
      campaignId: query.campaign_id,
      tz: query.tz,
    });
  }
}
