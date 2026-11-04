import { Injectable, NotFoundException } from '@nestjs/common';
import { CampaignRepository } from '../../database';
import { JDService } from '../../job-descriptions/jd.service';
import { UpdateJobDescriptionDto } from '../../job-descriptions/dto';
import { requireScopedCampaign } from './scoped-campaign';

/** Update the job description linked to a campaign the user can see. */
@Injectable()
export class UpdateCampaignJdUseCase {
  constructor(
    private readonly campaigns: CampaignRepository,
    private readonly jdService: JDService,
  ) {}

  async execute(
    userId: string,
    campaignId: string,
    dto: UpdateJobDescriptionDto,
  ) {
    const campaign = await requireScopedCampaign(
      this.campaigns,
      userId,
      campaignId,
    );
    if (!campaign.job_description_id) {
      throw new NotFoundException('No job description linked to this campaign');
    }
    return this.jdService.updateJobDescription(
      userId,
      campaign.job_description_id,
      dto,
    );
  }
}
