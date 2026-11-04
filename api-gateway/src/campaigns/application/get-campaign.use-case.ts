import { Injectable } from '@nestjs/common';
import { CampaignRepository } from '../../database';
import { requireScopedCampaign } from './scoped-campaign';

/** A single campaign visible to the user (404 otherwise). */
@Injectable()
export class GetCampaignUseCase {
  constructor(private readonly campaigns: CampaignRepository) {}

  execute(userId: string, campaignId: string) {
    return requireScopedCampaign(this.campaigns, userId, campaignId);
  }
}
