import {
  BadRequestException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import Redis from 'ioredis';
import { REDIS_CLIENT } from '../common/redis';
import { GrpcClientService } from '../grpc-client';
import { DatabaseService } from '../database';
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

export const MAX_AI_QUESTION_PROPOSALS = 3;
export const AI_PROPOSAL_TTL_SECONDS = 86400; // 24 hours

export interface AiProposedQuestion {
  question_text: string;
  expected_answer: string;
  topic?: string;
  difficulty?: 'easy' | 'medium' | 'hard';
}

export interface ProposeQuestionsResponse {
  questions: AiProposedQuestion[];
  remaining_changes: number;
  max_changes: number;
}

/** SQL predicate: campaign expected_answer is empty or crawler junk ($81, $7a, …). */
const EMPTY_OR_JUNK_ANSWER_SQL = `(
  cq.expected_answer IS NULL
  OR btrim(cq.expected_answer) = ''
  OR cq.expected_answer ~ '^\\$[0-9a-fA-F]{2,4}$'
  OR (length(btrim(cq.expected_answer)) <= 5 AND cq.expected_answer ~ '^\\$')
)`;

@Injectable()
export class CampaignQuestionsService {
  constructor(
    private readonly db: DatabaseService,
    @Optional() @Inject(REDIS_CLIENT) private readonly redis?: Redis,
    @Optional() private readonly grpcClient?: GrpcClientService,
  ) {}

  private async getScoped(userId: string, campaignId: string) {
    const result = await this.db.query(
      `SELECT c.* FROM campaigns c
       JOIN organization_members om ON om.org_id = c.organization_id
       WHERE c.id = $1 AND om.user_id = $2`,
      [campaignId, userId],
    );
    if (!result.rows[0]) throw new NotFoundException('Campaign not found');
    return result.rows[0];
  }

  /** Fill empty/junk campaign answers from linked bank items (language-aware). */
  private async hydrateEmptyAnswersFromBank(campaignId: string) {
    await this.db.query(
      `UPDATE campaign_questions cq
       SET expected_answer = COALESCE(
         CASE
           WHEN cq.language = 'vi' THEN NULLIF(btrim(qbi.expected_answer_vi), '')
           ELSE NULLIF(btrim(qbi.expected_answer_en), '')
         END,
         CASE
           WHEN cq.language = 'vi' THEN NULLIF(btrim(qbi.expected_answer_en), '')
           ELSE NULLIF(btrim(qbi.expected_answer_vi), '')
         END,
         cq.expected_answer
       )
       FROM question_bank_items qbi
       WHERE cq.campaign_id = $1
         AND cq.question_bank_item_id = qbi.id
         AND ${EMPTY_OR_JUNK_ANSWER_SQL}
         AND COALESCE(
           NULLIF(btrim(qbi.expected_answer_en), ''),
           NULLIF(btrim(qbi.expected_answer_vi), '')
         ) IS NOT NULL`,
      [campaignId],
    );
  }

  async listQuestions(userId: string, campaignId: string) {
    await this.getScoped(userId, campaignId);
    await this.hydrateEmptyAnswersFromBank(campaignId);
    const result = await this.db.query(
      `SELECT * FROM campaign_questions
       WHERE campaign_id = $1 ORDER BY sort_order ASC, created_at ASC`,
      [campaignId],
    );
    return result.rows;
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
      const bankRows = await this.db.query(
        `SELECT id, question_text_en, question_text_vi,
                expected_answer_en, expected_answer_vi
         FROM question_bank_items WHERE id = ANY($1::uuid[])`,
        [bankIds],
      );
      for (const row of bankRows.rows) {
        bankById.set(row.id, {
          question_text_en: row.question_text_en,
          question_text_vi: row.question_text_vi,
          expected_answer_en: row.expected_answer_en,
          expected_answer_vi: row.expected_answer_vi,
        });
      }
    }

    const client = await this.db.getClient();
    try {
      await client.query('BEGIN');
      await client.query(
        `DELETE FROM campaign_questions WHERE campaign_id = $1`,
        [campaignId],
      );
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
        await client.query(
          `INSERT INTO campaign_questions
           (campaign_id, question_bank_item_id, question_text, expected_answer,
            language, source, sort_order)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [
            campaignId,
            q.question_bank_item_id ?? null,
            questionText,
            expected,
            q.language,
            q.source === 'system' ? 'system' : q.source,
            q.sort_order,
          ],
        );
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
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

    const jd = await this.db.query(
      `SELECT title, description_text, competencies
       FROM job_descriptions WHERE id = $1`,
      [campaign.job_description_id],
    );
    if (!jd.rows[0]) return emptyRecommendResponse(safeLimit);

    const title =
      String(jd.rows[0].title ?? '').trim() ||
      String(campaign.title ?? '').trim();
    const descriptionText = String(jd.rows[0].description_text ?? '');
    const competencies = jd.rows[0].competencies;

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
    const candidates = await this.db.query(
      `SELECT id, question_text_en, question_text_vi,
              expected_answer_en, expected_answer_vi,
              tags, category, difficulty, scope, created_at
       FROM question_bank_items
       WHERE scope = 'system'
         AND tags && $1::text[]
       ORDER BY
         CASE WHEN tags && $2::text[] THEN 0 ELSE 1 END,
         created_at ASC
       LIMIT $3`,
      [groupTags, primaryTags, prefilterLimit],
    );

    // If tag prefilter returns nothing (untagged bank), fall back to capped system sample.
    let rows = candidates.rows as QuestionBankRow[];
    if (!rows.length) {
      const fallback = await this.db.query(
        `SELECT id, question_text_en, question_text_vi,
                expected_answer_en, expected_answer_vi,
                tags, category, difficulty, scope, created_at
         FROM question_bank_items
         WHERE scope = 'system'
         ORDER BY created_at ASC
         LIMIT $1`,
        [prefilterLimit],
      );
      rows = fallback.rows as QuestionBankRow[];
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
      const jd = await this.db.query(
        `SELECT title, description_text, competencies FROM job_descriptions WHERE id = $1`,
        [campaign.job_description_id],
      );
      if (jd.rows[0]) {
        title = String(jd.rows[0].title ?? '').trim() || title;
        descriptionText = String(jd.rows[0].description_text ?? '');
        if (Array.isArray(jd.rows[0].competencies)) {
          competencies = jd.rows[0].competencies.filter(
            (c: unknown): c is string => typeof c === 'string',
          );
        }
      }
    }

    const language: 'en' | 'vi' =
      campaign.language_preference === 'vi' ? 'vi' : 'en';

    const questions = await this.generateJdTailoredQuestions({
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

  private async generateJdTailoredQuestions(params: {
    title: string;
    descriptionText: string;
    competencies: string[];
    language: 'en' | 'vi';
    campaignId: string;
  }): Promise<AiProposedQuestion[]> {
    const { title, descriptionText, competencies, language, campaignId } =
      params;
    const isVi = language === 'vi';

    const primarySkill =
      competencies[0] ||
      (isVi ? 'chuyên môn cốt lõi theo JD' : 'core technical requirement');
    const secondarySkill =
      competencies[1] ||
      (isVi ? 'xử lý sự cố và tối ưu' : 'system troubleshooting');
    const tertiarySkill =
      competencies[2] ||
      (isVi
        ? 'kiến trúc và quy chuẩn phát triển'
        : 'architecture & best practices');

    // Attempt AI Service gRPC call if available
    if (this.grpcClient) {
      try {
        const calls = [0, 1, 2].map((idx) =>
          this.grpcClient!.callGenerateQuestion(
            {
              sessionId: `propose-${campaignId}-${Date.now()}-${idx}`,
              jobDescriptionText: descriptionText || title,
              competencies: competencies.slice(0, 5),
              questionIndex: idx,
              isGreeting: false,
              prescribedQuestionText: '',
              expectedAnswer: '',
              questionSource: 'custom_ai_proposal',
            },
            { deadlineMs: 4000 },
          ),
        );
        const settled = await Promise.allSettled(calls);
        const valid = settled
          .filter(
            (r): r is PromiseFulfilledResult<any> =>
              r.status === 'fulfilled' &&
              Boolean(r.value?.questionText?.trim()),
          )
          .map((r) => r.value);

        if (valid.length >= 3) {
          return valid.slice(0, 3).map((res, i) => {
            const concepts =
              Array.isArray(res.expectedConcepts) &&
              res.expectedConcepts.length > 0
                ? res.expectedConcepts.join('; ')
                : isVi
                  ? 'Nêu rõ nguyên lý, giải thích các quyết định thiết kế và liên hệ kinh nghiệm dự án thực tế.'
                  : 'Explain core principles, rationalize design choices, and reference practical project experience.';
            const expectedAnswer = isVi
              ? `Ứng viên cần giải thích rõ: ${concepts}`
              : `Candidate should clearly cover: ${concepts}`;
            return {
              question_text: res.questionText.trim(),
              expected_answer: expectedAnswer,
              topic:
                res.topic ||
                (i === 0
                  ? isVi
                    ? 'Chuyên môn cốt lõi'
                    : 'Core Expertise'
                  : i === 1
                    ? isVi
                      ? 'Xử lý tình huống'
                      : 'Scenario & Troubleshooting'
                    : isVi
                      ? 'Kiến trúc & Tối ưu'
                      : 'System & Best Practices'),
              difficulty: (res.difficultyLevel === 'hard' ||
              res.difficultyLevel === 'easy'
                ? res.difficultyLevel
                : 'medium') as 'easy' | 'medium' | 'hard',
            };
          });
        }
      } catch {
        // Fall back to synthesized questions
      }
    }

    // High quality domain-aligned options tailored to JD requirements
    if (isVi) {
      return [
        {
          question_text: `Với vị trí ${title}, bạn có thể chia sẻ một bài toán kỹ thuật phức tạp liên quan đến ${primarySkill} mà bạn từng trực tiếp thiết kế hoặc tối ưu? Bạn đã cân nhắc những phương án nào trước khi quyết định?`,
          expected_answer: `Ứng viên cần làm rõ: (1) Bối cảnh và khó khăn kỹ thuật với ${primarySkill}; (2) Phân tích ưu/nhược điểm các giải pháp kiến trúc; (3) Kết quả đo lường thực tế (tốc độ xử lý, độ trễ hoặc độ ổn định).`,
          topic: 'Chuyên môn kỹ thuật cốt lõi',
          difficulty: 'medium',
        },
        {
          question_text: `Trong một hệ thống đang vận hành, nếu xảy ra tình trạng nghẽn hiệu năng (bottleneck) hoặc lỗi xử lý liên quan đến ${secondarySkill}, quy trình bạn truy vết (debug) qua log, metrics và giải pháp khắc phục là gì?`,
          expected_answer: `Ứng viên cần thể hiện: (1) Phương pháp phân tích nguyên nhân gốc (Root Cause Analysis); (2) Các công cụ profiling / APM / logging sử dụng; (3) Biện pháp khắc phục ngắn hạn và giải pháp dài hạn để ngăn tái diễn.`,
          topic: 'Xử lý tình huống & Tối ưu thực tế',
          difficulty: 'hard',
        },
        {
          question_text: `Khi phát triển các module cho ${title}, bạn áp dụng các tiêu chuẩn và best practices nào về ${tertiarySkill}, bảo mật dữ liệu và kiểm thử tự động để đảm bảo hệ thống dễ bảo trì khi mở rộng quy mô?`,
          expected_answer: `Ứng viên cần nêu: (1) Quy chuẩn thiết kế mã nguồn và module; (2) Chiến lược kiểm thử tự động (Unit / Integration Test); (3) Cơ chế kiểm soát bảo mật, logging và tự động hóa triển khai.`,
          topic: 'Kiến trúc hệ thống & Best Practices',
          difficulty: 'medium',
        },
      ];
    } else {
      return [
        {
          question_text: `For this ${title} position, could you describe a complex engineering problem involving ${primarySkill} that you personally designed or optimized? What alternative solutions did you evaluate before deciding?`,
          expected_answer: `The candidate should articulate: (1) Specific context and technical challenge with ${primarySkill}; (2) Trade-off analysis among architectural alternatives; (3) Measurable outcome (latency, throughput, or reliability gains).`,
          topic: 'Core Technical Competency',
          difficulty: 'medium',
        },
        {
          question_text: `In a production environment, if a major performance bottleneck or processing issue occurs around ${secondarySkill}, what is your end-to-end diagnostic and troubleshooting workflow?`,
          expected_answer: `The candidate should demonstrate: (1) Root Cause Analysis methodology; (2) Profiling, APM, and distributed logging tools utilized; (3) Immediate mitigation strategy and long-term preventive measures.`,
          topic: 'Troubleshooting & Incident Response',
          difficulty: 'hard',
        },
        {
          question_text: `When building services for ${title}, what engineering standards and patterns do you follow regarding ${tertiarySkill}, data security, and automated testing to ensure long-term maintainability?`,
          expected_answer: `The candidate should cover: (1) Modular architecture and clean code practices; (2) Automated testing strategy (Unit / Integration); (3) Security hardening, observability, and CI/CD automation.`,
          topic: 'System Design & Best Practices',
          difficulty: 'medium',
        },
      ];
    }
  }
}
