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

  async update(
    id: string,
    fields: { title?: string; descriptionText?: string },
    client: PoolClient,
  ): Promise<JobDescriptionRow | null> {
    const updates: string[] = [];
    const values: unknown[] = [];
    let paramIndex = 1;

    if (fields.title !== undefined) {
      updates.push(`title = $${paramIndex++}`);
      values.push(fields.title);
    }
    if (fields.descriptionText !== undefined) {
      updates.push(`description_text = $${paramIndex++}`);
      values.push(fields.descriptionText);
    }

    if (updates.length === 0) {
      return this.findById(id);
    }

    // Reset analysis status when content changes
    updates.push(`analysis_status = $${paramIndex++}`);
    values.push('pending');

    updates.push(`competencies = $${paramIndex++}`);
    values.push(null);

    values.push(id);
    const sql = `UPDATE job_descriptions SET ${updates.join(', ')} WHERE id = $${paramIndex} RETURNING *`;
    const result = await this.queryWith<JobDescriptionRow>(client, sql, values);
    return result.rows[0] ?? null;
  }

  async findById(id: string): Promise<JobDescriptionRow | null> {
    return this.queryOne<JobDescriptionRow>(
      'SELECT * FROM job_descriptions WHERE id = $1',
      [id],
    );
  }

  /**
   * Fetch a JD only when `userId` may read it: the owner, a member of an
   * organization whose campaign uses it, or a user who has an interview
   * session on it (the candidate). Returns null otherwise.
   */
  async findAccessibleById(
    id: string,
    userId: string,
  ): Promise<JobDescriptionRow | null> {
    return this.queryOne<JobDescriptionRow>(
      `SELECT jd.* FROM job_descriptions jd
        WHERE jd.id = $1
          AND (
            jd.user_id = $2
            OR EXISTS (
              SELECT 1 FROM campaigns c
                JOIN organization_members om ON om.org_id = c.organization_id
               WHERE c.job_description_id = jd.id AND om.user_id = $2)
            OR EXISTS (
              SELECT 1 FROM interview_sessions s
               WHERE s.job_description_id = jd.id AND s.user_id = $2)
          )`,
      [id, userId],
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
