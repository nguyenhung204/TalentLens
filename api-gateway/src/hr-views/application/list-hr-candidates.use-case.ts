import { Injectable } from '@nestjs/common';
import { CampaignRepository, HrCandidateQueryRepository } from '../../database';
import type { HrCandidateRow } from '../../database/types/hr-views.types';
import { assertOrgMember } from '../../campaigns/application/scoped-campaign';
import {
  clampPage,
  parseCandidateFilter,
  toPaged,
  type Paged,
} from '../domain/list-filter';
import type { HrCandidatesCommand } from '../interfaces';

/** One page of campaign candidates of an organization (GET /hr/candidates). */
@Injectable()
export class ListHrCandidatesUseCase {
  constructor(
    private readonly campaigns: CampaignRepository,
    private readonly candidates: HrCandidateQueryRepository,
  ) {}

  async execute(command: HrCandidatesCommand): Promise<Paged<HrCandidateRow>> {
    await assertOrgMember(
      this.campaigns,
      command.userId,
      command.organizationId,
    );
    const page = clampPage(command.page, command.pageSize);
    const { items, total } = await this.candidates.listPage(
      {
        organizationId: command.organizationId,
        campaignId: command.campaignId ?? null,
        now: new Date(),
        ...parseCandidateFilter(command),
      },
      page,
    );
    return toPaged(items, total, page);
  }
}
