import {
  BadRequestException,
  HttpException,
  NotFoundException,
  HttpStatus,
  Inject,
  Injectable,
  Optional,
} from '@nestjs/common';
import Redis from 'ioredis';
import { REDIS_CLIENT } from '../common/redis';
import { GrpcClientService } from '../grpc-client';
import {
  CampaignQuestionRepository,
  CampaignRepository,
  JobDescriptionRepository,
  TransactionManager,
} from '../database';
import { ReplaceCampaignQuestionsDto } from './dto';
import {
  answerForLanguage,
  isUsableExpectedAnswer,
} from './expected-answer.util';
import {
  buildPrefilterTags,
  buildPrimaryPrefilterTags,
  DEFAULT_PREFILTER_LIMIT,
  emptyRecommendResponse,
  mapHrGroups,
  extractJobProfile,
  runRecommendPipeline,
  type RecommendResponse,
} from './recommend';
import type { QuestionBankRow } from './recommend/types';
import {
  generateJdTailoredQuestions,
  type AiProposedQuestion,
} from './ai-question-proposals';

export type { AiProposedQuestion } from './ai-question-proposals';

export const MAX_AI_QUESTION_PROPOSALS = 3;
export const AI_PROPOSAL_TTL_SECONDS = 86400; // 24 hours

export interface ProposeQuestionsResponse {
  questions: AiProposedQuestion[];
  remaining_changes: number;
  max_changes: number;
}

@Injectable()
export class CampaignQuestionsService {
  constructor(
    private readonly tx: TransactionManager,
    private readonly campaignRepo: CampaignRepository,
    private readonly questionRepo: CampaignQuestionRepository,
    private readonly jdRepo: JobDescriptionRepository,
    @Optional() @Inject(REDIS_CLIENT) private readonly redis?: Redis,
    @Optional() private readonly grpcClient?: GrpcClientService,
  ) {}

  private async getScoped(userId: string, campaignId: string) {
    const campaign = await this.campaignRepo.findScoped(userId, campaignId);
    if (!campaign) throw new NotFoundException('Campaign not found');
    return campaign;
  }

  async listQuestions(userId: string, campaignId: string) {
    await this.getScoped(userId, campaignId);
    await this.questionRepo.hydrateEmptyAnswersFromBank(campaignId);
    return this.questionRepo.listByCampaign(campaignId);
  }

  /**
   * Replace campaign_questions only. Never writes question_bank_items.
   * Bank-linked question_text is always resolved from the bank (client cannot
   * customize wording). HR custom answers (and fully custom questions) stay
   * org/campaign-scoped. Bank sample answers are copied only when the
   * submitted answer is empty/junk.
   */
  async replaceQuestions(
    userId: string,
    campaignId: string,
    dto: ReplaceCampaignQuestionsDto,
  ) {
    const campaign = await this.getScoped(userId, campaignId);
    if (campaign.status !== 'draft' && campaign.status !== 'published') {
      throw new BadRequestException(
        'Questions can only be edited for draft or published campaigns',
      );
    }
    if (!dto.questions?.length) {
      throw new BadRequestException('At least one question is required');
    }

    const bankIds = [
      ...new Set(
        dto.questions
          .map((q) => q.question_bank_item_id)
          .filter((id): id is string => Boolean(id)),
      ),
    ];
    const bankById = new Map<
      string,
      {
        question_text_en: string;
        question_text_vi: string | null;
        expected_answer_en: string | null;
        expected_answer_vi: string | null;
      }
    >();
    if (bankIds.length > 0) {
      const bankRows = await this.questionRepo.findBankItemsByIds(bankIds);
      for (const row of bankRows) {
        bankById.set(row.id, {
          question_text_en: row.question_text_en,
          question_text_vi: row.question_text_vi,
          expected_answer_en: row.expected_answer_en,
          expected_answer_vi: row.expected_answer_vi,
        });
      }
    }

    await this.tx.execute(async (client) => {
      await this.questionRepo.deleteByCampaign(client, campaignId);
      for (const q of dto.questions) {
        let questionText = q.question_text;
        let expected = q.expected_answer ?? '';
        // Bank-linked rows: question text is always from the bank (not client-editable).
        // Preserve non-empty HR-customized answers; never overwrite with bank.
        if (q.question_bank_item_id) {
          const bank = bankById.get(q.question_bank_item_id);
          if (bank) {
            const lang = q.language === 'vi' ? 'vi' : 'en';
            questionText =
              lang === 'vi'
                ? bank.question_text_vi || bank.question_text_en
                : bank.question_text_en;
            if (!isUsableExpectedAnswer(expected)) {
              expected = answerForLanguage(
                lang,
                bank.expected_answer_en,
                bank.expected_answer_vi,
              );
            }
          }
        }
        await this.questionRepo.insert(client, {
          campaignId,
          questionBankItemId: q.question_bank_item_id ?? null,
          questionText,
          expectedAnswer: expected,
          language: q.language,
          source: q.source === 'system' ? 'system' : q.source,
          sortOrder: q.sort_order,
        });
      }
    });
    return this.listQuestions(userId, campaignId);
  }

  async recommendQuestions(
    userId: string,
    campaignId: string,
    limit = 20,
  ): Promise<RecommendResponse> {
    const safeLimit = Math.max(1, Math.min(100, Number(limit) || 20));
    const campaign = await this.getScoped(userId, campaignId);
    if (!campaign.job_description_id) {
      return emptyRecommendResponse(safeLimit);
    }

    const jd = await this.jdRepo.findById(campaign.job_description_id);
    if (!jd) return emptyRecommendResponse(safeLimit);

    const title =
      String(jd.title ?? '').trim() || String(campaign.title ?? '').trim();
    const descriptionText = String(jd.description_text ?? '');
    const competencies = jd.competencies;

    const profile = extractJobProfile({
      title,
      descriptionText,
      competencies,
    });
    const techGroups = mapHrGroups({
      title: profile.title,
      competencies: profile.competencies,
      descriptionText: profile.descriptionText,
    });
    const groupTags = buildPrefilterTags(techGroups);
    const primaryTags = buildPrimaryPrefilterTags(techGroups);
    const prefilterLimit = Math.max(
      50,
      Number(process.env.JD_PREFILTER_LIMIT ?? DEFAULT_PREFILTER_LIMIT) || 300,
    );

    // Prefer primary role groups (e.g. backend/frontend) over supporting devops
    // so a dense git bank cannot fill the entire LIMIT via created_at order.
    let rows = (await this.questionRepo.findSystemBankByTags(
      groupTags,
      primaryTags,
      prefilterLimit,
    )) as QuestionBankRow[];

    // If tag prefilter returns nothing (untagged bank), fall back to capped system sample.
    if (!rows.length) {
      rows = (await this.questionRepo.findSystemBankSample(
        prefilterLimit,
      )) as QuestionBankRow[];
    }

    return runRecommendPipeline({
      title,
      descriptionText,
      competencies,
      candidates: rows,
      limit: safeLimit,
    });
  }

  private async getProposalUsage(
    userId: string,
    campaignId: string,
  ): Promise<number> {
    if (!this.redis) return 0;
    try {
      const key = `ai_question_proposals:${userId}:${campaignId}`;
      const val = await this.redis.get(key);
      return val ? parseInt(val, 10) : 0;
    } catch {
      return 0;
    }
  }

  private async incrementProposalUsage(
    userId: string,
    campaignId: string,
  ): Promise<number> {
    if (!this.redis) return 1;
    const key = `ai_question_proposals:${userId}:${campaignId}`;
    try {
      const pipeline = this.redis.pipeline();
      pipeline.incr(key);
      pipeline.expire(key, AI_PROPOSAL_TTL_SECONDS);
      const results = await pipeline.exec();
      return results?.[0]?.[1] ? Number(results[0][1]) : 1;
    } catch {
      return 1;
    }
  }

  async getAiQuestionProposalsStatus(userId: string, campaignId: string) {
    await this.getScoped(userId, campaignId);
    const used = await this.getProposalUsage(userId, campaignId);
    return {
      remaining_changes: Math.max(0, MAX_AI_QUESTION_PROPOSALS - used),
      max_changes: MAX_AI_QUESTION_PROPOSALS,
      used,
    };
  }

  async proposeCustomQuestions(
    userId: string,
    campaignId: string,
  ): Promise<ProposeQuestionsResponse> {
    const campaign = await this.getScoped(userId, campaignId);
    const currentUsage = await this.getProposalUsage(userId, campaignId);

    if (currentUsage >= MAX_AI_QUESTION_PROPOSALS) {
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
      const jd = await this.jdRepo.findById(campaign.job_description_id);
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

    const newCount = await this.incrementProposalUsage(userId, campaignId);
    const remaining = Math.max(0, MAX_AI_QUESTION_PROPOSALS - newCount);

    return {
      questions,
      remaining_changes: remaining,
      max_changes: MAX_AI_QUESTION_PROPOSALS,
    };
  }
}
