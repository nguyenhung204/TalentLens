import { Injectable, NotFoundException } from '@nestjs/common';
import { CampaignRepository } from '../../database';
import { JDService } from '../../job-descriptions/jd.service';
import { requireScopedCampaign } from './scoped-campaign';

/** Job description linked to a campaign the user can see. */
@Injectable()
export class GetCampaignJdUseCase {
  constructor(
    private readonly campaigns: CampaignRepository,
    private readonly jdService: JDService,
  ) {}

  async execute(userId: string, campaignId: string) {
    const campaign = await requireScopedCampaign(
      this.campaigns,
      userId,
      campaignId,
    );
    if (!campaign.job_description_id) {
      throw new NotFoundException('No job description linked to this campaign');
    }
    return this.jdService.getJobDescription(campaign.job_description_id);
  }
}
