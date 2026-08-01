import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Pool } from 'pg';
import { PG_POOL } from '../interviews/pg.provider';
import { ReplaceCampaignQuestionsDto } from './dto';

@Injectable()
export class CampaignQuestionsService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool) {}

  private async getScoped(userId: string, campaignId: string) {
    const result = await this.pool.query(
      `SELECT c.* FROM campaigns c
       JOIN organization_members om ON om.org_id = c.organization_id
       WHERE c.id = $1 AND om.user_id = $2`,
      [campaignId, userId],
    );
    if (!result.rows[0]) throw new NotFoundException('Campaign not found');
    return result.rows[0];
  }

  async listQuestions(userId: string, campaignId: string) {
    await this.getScoped(userId, campaignId);
    const result = await this.pool.query(
      `SELECT * FROM campaign_questions
       WHERE campaign_id = $1 ORDER BY sort_order ASC, created_at ASC`,
      [campaignId],
    );
    return result.rows;
  }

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
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `DELETE FROM campaign_questions WHERE campaign_id = $1`,
        [campaignId],
      );
      for (const q of dto.questions) {
        await client.query(
          `INSERT INTO campaign_questions
           (campaign_id, question_bank_item_id, question_text, expected_answer,
            language, source, sort_order)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [
            campaignId,
            q.question_bank_item_id ?? null,
            q.question_text,
            q.expected_answer ?? '',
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

  async recommendQuestions(userId: string, campaignId: string, limit = 20) {
    const campaign = await this.getScoped(userId, campaignId);
    if (!campaign.job_description_id) {
      return [];
    }
    const jd = await this.pool.query(
      `SELECT description_text, competencies FROM job_descriptions WHERE id = $1`,
      [campaign.job_description_id],
    );
    if (!jd.rows[0]) return [];

    const jdText = String(jd.rows[0].description_text ?? '').toLowerCase();
    const competencies: string[] = Array.isArray(jd.rows[0].competencies)
      ? jd.rows[0].competencies
      : [];

    const systemQuestions = await this.pool.query(
      `SELECT * FROM question_bank_items
       WHERE scope = 'system'
       ORDER BY created_at ASC`,
    );

    const scored = systemQuestions.rows.map((q) => {
      const tags: string[] = q.tags ?? [];
      let score = 0;
      for (const tag of tags) {
        const t = String(tag).toLowerCase();
        if (jdText.includes(t)) score += 2;
        for (const comp of competencies) {
          if (String(comp).toLowerCase().includes(t)) score += 3;
        }
      }
      if (q.category && jdText.includes(String(q.category).toLowerCase())) {
        score += 1;
      }
      return { ...q, recommendation_score: score };
    });

    return scored
      .sort((a, b) => b.recommendation_score - a.recommendation_score)
      .slice(0, limit);
  }
}
