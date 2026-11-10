import { Injectable } from '@nestjs/common';
import {
  CampaignRepository,
  HrCandidateQueryRepository,
  HrReportQueryRepository,
} from '../../database';
import type { CampaignGroupRow } from '../../database/types/hr-views.types';
import { assertOrgMember } from '../../campaigns/application/scoped-campaign';
import {
  clampPage,
  parseCandidateFilter,
  parseReportFilter,
  toPaged,
  type Paged,
} from '../domain/list-filter';
import type { HrCampaignGroupsCommand } from '../interfaces';

export const GROUP_DEFAULT_PAGE_SIZE = 10;
export const GROUP_MAX_PAGE_SIZE = 50;

/** Campaign headers for the grouped view of candidates or reports. */
@Injectable()
export class ListCampaignGroupsUseCase {
  constructor(
    private readonly campaigns: CampaignRepository,
    private readonly candidates: HrCandidateQueryRepository,
    private readonly reports: HrReportQueryRepository,
  ) {}

  async execute(
    command: HrCampaignGroupsCommand,
  ): Promise<Paged<CampaignGroupRow>> {
    await assertOrgMember(
      this.campaigns,
      command.userId,
      command.organizationId,
    );
    const page = clampPage(command.page, command.pageSize, {
      pageSize: GROUP_DEFAULT_PAGE_SIZE,
      maxPageSize: GROUP_MAX_PAGE_SIZE,
    });
    const organizationId = command.organizationId;
    const { items, total } =
      command.scope === 'reports'
        ? await this.reports.countByCampaign(
            { organizationId, ...parseReportFilter(command) },
            page,
          )
        : await this.candidates.countByCampaign(
            {
              organizationId,
              now: new Date(),
              ...parseCandidateFilter(command),
            },
            page,
          );
    return toPaged(items, total, page);
  }
}
