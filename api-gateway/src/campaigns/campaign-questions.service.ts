import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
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

/** SQL predicate: campaign expected_answer is empty or crawler junk ($81, $7a, …). */
const EMPTY_OR_JUNK_ANSWER_SQL = `(
  cq.expected_answer IS NULL
  OR btrim(cq.expected_answer) = ''
  OR cq.expected_answer ~ '^\\$[0-9a-fA-F]{2,4}$'
  OR (length(btrim(cq.expected_answer)) <= 5 AND cq.expected_answer ~ '^\\$')
)`;

@Injectable()
export class CampaignQuestionsService {
  constructor(private readonly db: DatabaseService) {}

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
}
