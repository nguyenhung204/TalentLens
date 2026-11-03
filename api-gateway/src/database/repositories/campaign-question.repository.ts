import { Injectable } from '@nestjs/common';
import { PoolClient } from 'pg';
import { BaseRepository } from '../base.repository';

export interface CampaignQuestionRow {
  id: string;
  campaign_id: string;
  question_bank_item_id: string | null;
  question_text: string;
  expected_answer: string | null;
  language: string;
  source: string;
  sort_order: number;
  created_at: Date;
  [key: string]: unknown;
}

export interface QuestionBankTextRow {
  id: string;
  question_text_en: string;
  question_text_vi: string | null;
  expected_answer_en: string | null;
  expected_answer_vi: string | null;
}

export interface SystemBankQuestionRow extends QuestionBankTextRow {
  tags: string[] | null;
  category: string | null;
  difficulty: string | null;
  scope: string;
  created_at: Date;
}

export interface InsertCampaignQuestionInput {
  campaignId: string;
  questionBankItemId: string | null;
  questionText: string;
  expectedAnswer: string;
  language: string;
  source: string;
  sortOrder: number;
}

/** SQL predicate: campaign expected_answer is empty or crawler junk ($81, $7a, …). */
const EMPTY_OR_JUNK_ANSWER_SQL = `(
  cq.expected_answer IS NULL
  OR btrim(cq.expected_answer) = ''
  OR cq.expected_answer ~ '^\\$[0-9a-fA-F]{2,4}$'
  OR (length(btrim(cq.expected_answer)) <= 5 AND cq.expected_answer ~ '^\\$')
)`;

/**
 * Persistence boundary for campaign_questions plus read-only access to
 * question_bank_items (this repository never writes the bank).
 */
@Injectable()
export class CampaignQuestionRepository extends BaseRepository {
  /** Fill empty/junk campaign answers from linked bank items (language-aware). */
  async hydrateEmptyAnswersFromBank(campaignId: string): Promise<void> {
    await this.query(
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

  async listByCampaign(campaignId: string): Promise<CampaignQuestionRow[]> {
    const result = await this.query<CampaignQuestionRow>(
      `SELECT * FROM campaign_questions
       WHERE campaign_id = $1 ORDER BY sort_order ASC, created_at ASC`,
      [campaignId],
    );
    return result.rows;
  }

  async deleteByCampaign(
    client: PoolClient,
    campaignId: string,
  ): Promise<void> {
    await this.queryWith(
      client,
      `DELETE FROM campaign_questions WHERE campaign_id = $1`,
      [campaignId],
    );
  }

  async insert(
    client: PoolClient,
    input: InsertCampaignQuestionInput,
  ): Promise<void> {
    await this.queryWith(
      client,
      `INSERT INTO campaign_questions
           (campaign_id, question_bank_item_id, question_text, expected_answer,
            language, source, sort_order)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        input.campaignId,
        input.questionBankItemId,
        input.questionText,
        input.expectedAnswer,
        input.language,
        input.source,
        input.sortOrder,
      ],
    );
  }

  async findBankItemsByIds(ids: string[]): Promise<QuestionBankTextRow[]> {
    const result = await this.query<QuestionBankTextRow>(
      `SELECT id, question_text_en, question_text_vi,
                expected_answer_en, expected_answer_vi
         FROM question_bank_items WHERE id = ANY($1::uuid[])`,
      [ids],
    );
    return result.rows;
  }

  /**
   * System bank items matching any of `groupTags`, primary-role tags first so
   * a dense bank for one group cannot fill the whole LIMIT via created_at.
   */
  async findSystemBankByTags(
    groupTags: string[],
    primaryTags: string[],
    limit: number,
  ): Promise<SystemBankQuestionRow[]> {
    const result = await this.query<SystemBankQuestionRow>(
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
      [groupTags, primaryTags, limit],
    );
    return result.rows;
  }

  /** Capped system sample, used when the tag prefilter matches nothing. */
  async findSystemBankSample(limit: number): Promise<SystemBankQuestionRow[]> {
    const result = await this.query<SystemBankQuestionRow>(
      `SELECT id, question_text_en, question_text_vi,
                expected_answer_en, expected_answer_vi,
                tags, category, difficulty, scope, created_at
         FROM question_bank_items
         WHERE scope = 'system'
         ORDER BY created_at ASC
         LIMIT $1`,
      [limit],
    );
    return result.rows;
  }
}
