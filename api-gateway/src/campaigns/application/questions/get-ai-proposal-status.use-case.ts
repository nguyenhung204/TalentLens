import { Inject, Injectable } from '@nestjs/common';
import { CampaignRepository } from '../../../database';
import {
  MAX_AI_QUESTION_PROPOSALS,
  remainingProposals,
} from '../../domain/proposal-quota';
import { PROPOSAL_QUOTA, type ProposalQuotaPort } from '../ports';
import { requireScopedCampaign } from '../scoped-campaign';

/** How many AI proposal rounds the user has left on a campaign. */
@Injectable()
export class GetAiProposalStatusUseCase {
  constructor(
    private readonly campaigns: CampaignRepository,
    @Inject(PROPOSAL_QUOTA) private readonly quota: ProposalQuotaPort,
  ) {}

  async execute(userId: string, campaignId: string) {
    await requireScopedCampaign(this.campaigns, userId, campaignId);
    const used = await this.quota.used(userId, campaignId);
    return {
      remaining_changes: remainingProposals(used),
      max_changes: MAX_AI_QUESTION_PROPOSALS,
      used,
    };
  }
}
