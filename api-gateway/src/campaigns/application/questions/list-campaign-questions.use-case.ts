import { Injectable } from '@nestjs/common';
import {
  CampaignQuestionRepository,
  CampaignRepository,
} from '../../../database';
import { requireScopedCampaign } from '../scoped-campaign';

/**
 * Questions of a campaign the user can see. Empty expected answers are first
 * hydrated from the question bank. The hydrate is ONE idempotent UPDATE
 * statement, so it is atomic on its own and needs no explicit transaction;
 * a concurrent reader sees either the old or the hydrated rows.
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
