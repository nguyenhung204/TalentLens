import {
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Optional,
} from '@nestjs/common';
import { GrpcClientService } from '../../../grpc-client';
import {
  CampaignRepository,
  JobDescriptionRepository,
} from '../../../database';
import {
  generateJdTailoredQuestions,
  type AiProposedQuestion,
} from '../../ai-question-proposals';
import {
  isProposalQuotaExhausted,
  MAX_AI_QUESTION_PROPOSALS,
  remainingProposals,
} from '../../domain/proposal-quota';
import { PROPOSAL_QUOTA, type ProposalQuotaPort } from '../ports';
import { requireScopedCampaign } from '../scoped-campaign';

export interface ProposeQuestionsResponse {
  questions: AiProposedQuestion[];
  remaining_changes: number;
  max_changes: number;
}

/**
 * Propose three JD-tailored custom questions (AI service with template
 * fallback), limited to MAX_AI_QUESTION_PROPOSALS rounds per user/campaign.
 * The quota is consumed only after the questions were generated.
 */
@Injectable()
export class ProposeAiQuestionsUseCase {
  constructor(
    private readonly campaigns: CampaignRepository,
    private readonly jds: JobDescriptionRepository,
    @Inject(PROPOSAL_QUOTA) private readonly quota: ProposalQuotaPort,
    @Optional() private readonly grpcClient?: GrpcClientService,
  ) {}

  async execute(
    userId: string,
    campaignId: string,
  ): Promise<ProposeQuestionsResponse> {
    const campaign = await requireScopedCampaign(
      this.campaigns,
      userId,
      campaignId,
    );
    const currentUsage = await this.quota.used(userId, campaignId);

    if (isProposalQuotaExhausted(currentUsage)) {
      throw new HttpException(
        {
          statusCode: HttpStatus.TOO_MANY_REQUESTS,
          message: `Bạn đã sử dụng hết số lần đổi câu hỏi do AI đề xuất cho chiến dịch này (tối đa ${MAX_AI_QUESTION_PROPOSALS} lần).`,
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    let title = String(campaign.title ?? '').trim();
    let descriptionText = '';
    let competencies: string[] = [];

    if (campaign.job_description_id) {
      const jd = await this.jds.findById(campaign.job_description_id);
      if (jd) {
        title = String(jd.title ?? '').trim() || title;
        descriptionText = String(jd.description_text ?? '');
        if (Array.isArray(jd.competencies)) {
          competencies = jd.competencies.filter(
            (c: unknown): c is string => typeof c === 'string',
          );
        }
      }
    }

    const language: 'en' | 'vi' =
      campaign.language_preference === 'vi' ? 'vi' : 'en';

    const questions = await generateJdTailoredQuestions(this.grpcClient, {
      title,
      descriptionText,
      competencies,
      language,
      campaignId,
    });

    const newCount = await this.quota.increment(userId, campaignId);

    return {
      questions,
      remaining_changes: remainingProposals(newCount),
      max_changes: MAX_AI_QUESTION_PROPOSALS,
    };
  }
}
