import { Injectable, NotFoundException } from '@nestjs/common';
import { OutboxService } from '../outbox/outbox.service';
import { CreateJobDescriptionDto, UpdateJobDescriptionDto } from './dto';
import { JobDescription } from './interfaces/job-description.interface';
import {
  JobDescriptionRepository,
  TransactionManager,
  type TxClient,
} from '../database';

@Injectable()
export class JDService {
  constructor(
    private readonly jobDescriptions: JobDescriptionRepository,
    private readonly tx: TransactionManager,
    private readonly outboxService: OutboxService,
  ) {}

  /**
   * Create a new job description, persist it, and write a
   * `job_description.created` event to the transactional outbox.
   * With `client`, both writes join the caller's transaction instead of
   * opening a new one (used when the JD is created together with a campaign).
   */
  async createJobDescription(
    userId: string,
    dto: CreateJobDescriptionDto,
    client?: TxClient,
  ): Promise<JobDescription> {
    if (client) return this.insertWithEvent(userId, dto, client);
    return this.tx.execute((c) => this.insertWithEvent(userId, dto, c));
  }

  private async insertWithEvent(
    userId: string,
    dto: CreateJobDescriptionDto,
    client: TxClient,
  ): Promise<JobDescription> {
    const jd = await this.jobDescriptions.create(
      {
        userId,
        title: dto.title,
        descriptionText: dto.description_text,
      },
      client,
    );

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

    return jd as JobDescription;
  }

  /**
   * Update an existing job description, reset analysis status,
   * and emit a `job_description.updated` event to trigger re-analysis.
   */
  async updateJobDescription(
    userId: string,
    jdId: string,
    dto: UpdateJobDescriptionDto,
  ): Promise<JobDescription> {
    return this.tx.execute(async (client) => {
      // Verify ownership
      const existing = await this.jobDescriptions.findById(jdId);
      if (!existing) {
        throw new NotFoundException('Job description not found');
      }
      if (existing.user_id !== userId) {
        throw new NotFoundException('Job description not found');
      }

      const updated = await this.jobDescriptions.update(
        jdId,
        {
          title: dto.title,
          descriptionText: dto.description_text,
        },
        client,
      );

      if (!updated) {
        throw new NotFoundException('Job description not found');
      }

      // Write domain event to outbox in the same transaction
      await this.outboxService.publishEvent(client, {
        aggregateType: 'job_description',
        aggregateId: updated.id,
        eventType: 'job_description.updated',
        topic: 'job_description.updated',
        payload: {
          jdId: updated.id,
          text: updated.description_text,
          title: updated.title,
          userId,
          timestamp: new Date().toISOString(),
        },
      });

      return updated as JobDescription;
    });
  }

  /**
   * Retrieve a job description by ID.
   */
  async getJobDescription(id: string): Promise<JobDescription> {
    const jd = await this.jobDescriptions.findById(id);
    if (!jd) {
      throw new NotFoundException('Job description not found');
    }
    return jd as JobDescription;
  }

  /**
   * Retrieve a job description on behalf of a user. Admins may read any JD;
   * everyone else only the ones they own, share through an organization
   * campaign, or interview on. Unauthorized reads look like "not found".
   */
  async getJobDescriptionForUser(
    id: string,
    userId: string,
    roles: readonly string[] = [],
  ): Promise<JobDescription> {
    if (roles.includes('admin')) {
      return this.getJobDescription(id);
    }
    const jd = await this.jobDescriptions.findAccessibleById(id, userId);
    if (!jd) {
      throw new NotFoundException('Job description not found');
    }
    return jd as JobDescription;
  }

  /**
   * List all job descriptions for a user.
   */
  async listJobDescriptions(userId: string): Promise<JobDescription[]> {
    return (await this.jobDescriptions.findByUser(userId)) as JobDescription[];
  }

  /**
   * Handle the `job_description.analyzed` event from the AI Service.
   * Updates competencies and sets analysis_status to 'completed'.
   */
  async handleAnalyzedEvent(
    jdId: string,
    competencies: Record<string, unknown>,
  ): Promise<void> {
    await this.jobDescriptions.markAnalyzed(jdId, competencies);
  }
}
