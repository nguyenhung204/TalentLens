import { Injectable } from '@nestjs/common';
import { CampaignRepository, HrReportQueryRepository } from '../../database';
import type { HrReportRow } from '../../database/types/hr-views.types';
import { assertOrgMember } from '../../campaigns/application/scoped-campaign';
import {
  clampPage,
  parseReportFilter,
  toPaged,
  type Paged,
} from '../domain/list-filter';
import type { HrReportsCommand } from '../interfaces';

/** One page of report-ready sessions of an organization (GET /hr/reports). */
@Injectable()
export class ListHrReportsUseCase {
  constructor(
    private readonly campaigns: CampaignRepository,
    private readonly reports: HrReportQueryRepository,
  ) {}

  async execute(command: HrReportsCommand): Promise<Paged<HrReportRow>> {
    await assertOrgMember(
      this.campaigns,
      command.userId,
      command.organizationId,
    );
    const page = clampPage(command.page, command.pageSize);
    const { items, total } = await this.reports.listPage(
      {
        organizationId: command.organizationId,
        campaignId: command.campaignId ?? null,
        ...parseReportFilter(command),
      },
      page,
    );
    return toPaged(items, total, page);
  }
}
