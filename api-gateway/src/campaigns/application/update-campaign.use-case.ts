import { BadRequestException, Injectable } from '@nestjs/common';
import { CampaignRepository } from '../../database';
import { UpdateCampaignDto } from '../dto';
import { isDraftEditable } from '../domain/campaign-rules';
import { requireScopedCampaign } from './scoped-campaign';

/** Edit campaign metadata; only drafts are editable. */
@Injectable()
export class UpdateCampaignUseCase {
  constructor(private readonly campaigns: CampaignRepository) {}

  async execute(userId: string, campaignId: string, dto: UpdateCampaignDto) {
    const campaign = await requireScopedCampaign(
      this.campaigns,
      userId,
      campaignId,
    );
    if (!isDraftEditable(campaign.status)) {
      throw new BadRequestException('Only draft campaigns can be edited');
    }
    return this.campaigns.update(campaignId, {
      title: dto.title ?? undefined,
      job_description_id: dto.job_description_id ?? undefined,
      language_preference: dto.language_preference ?? undefined,
      expires_at: dto.expires_at ? new Date(dto.expires_at) : undefined,
      screen_record_optional: dto.screen_record_optional ?? undefined,
    });
  }
}
