import { Injectable } from '@nestjs/common';
import { CampaignRepository } from '../../database';
import { CampaignRow } from '../../database/repositories/campaign.repository';
import { PaginatedResponse } from '../../history/interfaces';
import { totalPages } from '../domain/campaign-rules';
import { assertOrgMember } from './scoped-campaign';

/** Paginated campaigns of an organization the user belongs to. */
@Injectable()
export class ListCampaignsUseCase {
  constructor(private readonly campaigns: CampaignRepository) {}

  async execute(
    userId: string,
    orgId: string,
    page: number = 1,
    pageSize: number = 10,
  ): Promise<PaginatedResponse<CampaignRow>> {
    await assertOrgMember(this.campaigns, userId, orgId);
    const { items, total } = await this.campaigns.findByOrg(
      orgId,
      page,
      pageSize,
    );
    return {
      items,
      total,
      page,
      pageSize,
      totalPages: totalPages(total, pageSize),
    };
  }
}
