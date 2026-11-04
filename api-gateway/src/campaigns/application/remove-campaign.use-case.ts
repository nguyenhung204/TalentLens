import { BadRequestException, Injectable } from '@nestjs/common';
import { CampaignRepository } from '../../database';
import { requireScopedCampaign } from './scoped-campaign';

/** Delete a campaign unless an interview is in progress on one of its invites. */
@Injectable()
export class RemoveCampaignUseCase {
  constructor(private readonly campaigns: CampaignRepository) {}

  async execute(userId: string, campaignId: string) {
    await requireScopedCampaign(this.campaigns, userId, campaignId);
    if (await this.campaigns.hasActiveInvites(campaignId)) {
      throw new BadRequestException(
        'Cannot delete a campaign with an interview in progress',
      );
    }
    await this.campaigns.delete(campaignId);
    return { deleted: true };
  }
}
