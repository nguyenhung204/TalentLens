import { Injectable } from '@nestjs/common';
import { ReplaceCampaignQuestionsDto } from './dto';
import { ListCampaignQuestionsUseCase } from './application/questions/list-campaign-questions.use-case';
import { ReplaceCampaignQuestionsUseCase } from './application/questions/replace-campaign-questions.use-case';
import { RecommendCampaignQuestionsUseCase } from './application/questions/recommend-campaign-questions.use-case';
import { ProposeAiQuestionsUseCase } from './application/questions/propose-ai-questions.use-case';
import { GetAiProposalStatusUseCase } from './application/questions/get-ai-proposal-status.use-case';

export type { AiProposedQuestion } from './ai-question-proposals';
export type { ProposeQuestionsResponse } from './application/questions/propose-ai-questions.use-case';
export {
  AI_PROPOSAL_TTL_SECONDS,
  MAX_AI_QUESTION_PROPOSALS,
} from './domain/proposal-quota';

/** Facade kept for CampaignsService: every method delegates to one use-case. */
@Injectable()
export class CampaignQuestionsService {
  constructor(
    private readonly listUseCase: ListCampaignQuestionsUseCase,
    private readonly replaceUseCase: ReplaceCampaignQuestionsUseCase,
    private readonly recommendUseCase: RecommendCampaignQuestionsUseCase,
    private readonly proposeUseCase: ProposeAiQuestionsUseCase,
    private readonly proposalStatusUseCase: GetAiProposalStatusUseCase,
  ) {}

  listQuestions(userId: string, campaignId: string) {
    return this.listUseCase.execute(userId, campaignId);
  }

  replaceQuestions(
    userId: string,
    campaignId: string,
    dto: ReplaceCampaignQuestionsDto,
  ) {
    return this.replaceUseCase.execute(userId, campaignId, dto);
  }

  recommendQuestions(userId: string, campaignId: string, limit = 20) {
    return this.recommendUseCase.execute(userId, campaignId, limit);
  }

  proposeCustomQuestions(userId: string, campaignId: string) {
    return this.proposeUseCase.execute(userId, campaignId);
  }

  getAiQuestionProposalsStatus(userId: string, campaignId: string) {
    return this.proposalStatusUseCase.execute(userId, campaignId);
  }
}
