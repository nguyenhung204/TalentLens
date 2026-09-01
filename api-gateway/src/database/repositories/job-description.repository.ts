import { Injectable } from '@nestjs/common';
import { PoolClient } from 'pg';
import { BaseRepository } from '../base.repository';

export interface JobDescriptionRow {
  id: string;
  user_id: string;
  title: string;
  description_text: string;
  analysis_status: string;
  competencies: Record<string, unknown> | null;
  created_at: Date;
}

/** Persistence boundary for job_descriptions. */
@Injectable()
export class JobDescriptionRepository extends BaseRepository {
  async create(
    input: { userId: string; title: string; descriptionText: string },
    client: PoolClient,
  ): Promise<JobDescriptionRow> {
    const result = await this.queryWith<JobDescriptionRow>(
      client,
      `INSERT INTO job_descriptions (user_id, title, description_text)
       VALUES ($1, $2, $3)
       RETURNING *`,
      [input.userId, input.title, input.descriptionText],
    );
    return result.rows[0];
  }

  async findById(id: string): Promise<JobDescriptionRow | null> {
    return this.queryOne<JobDescriptionRow>(
      'SELECT * FROM job_descriptions WHERE id = $1',
      [id],
    );
  }

  async exists(id: string, client?: PoolClient): Promise<boolean> {
    const sql = 'SELECT 1 AS present FROM job_descriptions WHERE id = $1';
    const result = client
      ? await this.queryWith<{ present: number }>(client, sql, [id])
      : await this.query<{ present: number }>(sql, [id]);
    return result.rows.length > 0;
  }

  async findByUser(userId: string): Promise<JobDescriptionRow[]> {
    const result = await this.query<JobDescriptionRow>(
      'SELECT * FROM job_descriptions WHERE user_id = $1 ORDER BY created_at DESC',
      [userId],
    );
    return result.rows;
  }

  async getCompetencies(id: string): Promise<unknown> {
    const row = await this.queryOne<{ competencies: unknown }>(
      'SELECT competencies FROM job_descriptions WHERE id = $1',
      [id],
    );
    return row?.competencies ?? null;
  }

  async markAnalyzed(
    id: string,
    competencies: Record<string, unknown>,
  ): Promise<void> {
    await this.query(
      `UPDATE job_descriptions
       SET competencies = $1, analysis_status = 'completed'
       WHERE id = $2`,
      [JSON.stringify(competencies), id],
    );
  }
}
