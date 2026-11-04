import { Injectable } from '@nestjs/common';
import {
  CampaignQuestionRepository,
  CampaignRepository,
} from '../../../database';
import { requireScopedCampaign } from '../scoped-campaign';

/**
 * Questions of a campaign the user can see. Empty expected answers are first
 * hydrated from the question bank (an auto-commit write outside any
 * transaction — legacy behaviour kept as-is).
 */
@Injectable()
export class ListCampaignQuestionsUseCase {
  constructor(
    private readonly campaigns: CampaignRepository,
    private readonly questions: CampaignQuestionRepository,
  ) {}

  async execute(userId: string, campaignId: string) {
    await requireScopedCampaign(this.campaigns, userId, campaignId);
    await this.questions.hydrateEmptyAnswersFromBank(campaignId);
    return this.questions.listByCampaign(campaignId);
  }
}
