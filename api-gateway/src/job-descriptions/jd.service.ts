import { Injectable, Inject, NotFoundException } from '@nestjs/common';
import { Pool } from 'pg';
import { OutboxService } from '../outbox/outbox.service';
import { CreateJobDescriptionDto } from './dto/create-jd.dto';
import { JobDescription } from './interfaces/job-description.interface';
import { JD_PG_POOL } from './pg.provider';

@Injectable()
export class JDService {
  constructor(
    @Inject(JD_PG_POOL) private readonly pool: Pool,
    private readonly outboxService: OutboxService,
  ) {}

  /**
   * Create a new job description, persist it, and write a
   * `job_description.created` event to the transactional outbox.
   */
  async createJobDescription(
    userId: string,
    dto: CreateJobDescriptionDto,
  ): Promise<JobDescription> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      const result = await client.query(
        `INSERT INTO job_descriptions (user_id, title, description_text)
         VALUES ($1, $2, $3)
         RETURNING *`,
        [userId, dto.title, dto.description_text],
      );

      const jd = result.rows[0] as JobDescription;

      // Write domain event to outbox in the same transaction
      await this.outboxService.publishEvent(client, {
        aggregateType: 'job_description',
        aggregateId: jd.id,
        eventType: 'job_description.created',
        topic: 'job_description.created',
        payload: {
          jdId: jd.id,
          text: jd.description_text,
          title: jd.title,
          userId,
          timestamp: new Date().toISOString(),
        },
      });

      await client.query('COMMIT');
      return jd;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * Retrieve a job description by ID.
   */
  async getJobDescription(id: string): Promise<JobDescription> {
    const result = await this.pool.query(
      'SELECT * FROM job_descriptions WHERE id = $1',
      [id],
    );

    if (result.rows.length === 0) {
      throw new NotFoundException('Job description not found');
    }

    return result.rows[0] as JobDescription;
  }

  /**
   * List all job descriptions for a user.
   */
  async listJobDescriptions(userId: string): Promise<JobDescription[]> {
    const result = await this.pool.query(
      'SELECT * FROM job_descriptions WHERE user_id = $1 ORDER BY created_at DESC',
      [userId],
    );

    return result.rows as JobDescription[];
  }

  /**
   * Handle the `job_description.analyzed` event from the AI Service.
   * Updates competencies and sets analysis_status to 'completed'.
   */
  async handleAnalyzedEvent(
    jdId: string,
    competencies: Record<string, unknown>,
  ): Promise<void> {
    await this.pool.query(
      `UPDATE job_descriptions
       SET competencies = $1, analysis_status = 'completed'
       WHERE id = $2`,
      [JSON.stringify(competencies), jdId],
    );
  }
}
