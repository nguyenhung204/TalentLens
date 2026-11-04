import { Injectable } from '@nestjs/common';
import { CampaignRepository, CvImportRepository } from '../../../database';
import { requireScopedCampaign } from '../scoped-campaign';

/** All import items of a campaign the user can see. */
@Injectable()
export class ListImportItemsUseCase {
  constructor(
    private readonly campaigns: CampaignRepository,
    private readonly imports: CvImportRepository,
  ) {}

  async execute(userId: string, campaignId: string) {
    await requireScopedCampaign(this.campaigns, userId, campaignId);
    return this.imports.listItemsByCampaign(campaignId);
  }
}
