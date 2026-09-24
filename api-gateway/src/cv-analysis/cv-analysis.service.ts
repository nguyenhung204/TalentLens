import {
  Injectable,
  NotFoundException,
  ForbiddenException,
  Logger,
} from '@nestjs/common';

import { DatabaseService, CvRepository } from '../database';
import { OutboxService } from '../outbox/outbox.service';

import { CvAnalysisResult } from './interfaces';
import {
  HrEventsGateway,
  CvAnalysisProgressPayload,
} from '../realtime/hr-events.gateway';

export interface AnalysisResponse {
  data: CvAnalysisResult;
  actualLanguage: string;
  isFallback: boolean;
}

@Injectable()
export class CvAnalysisService {
  private readonly logger = new Logger(CvAnalysisService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly cvRepo: CvRepository,
    private readonly outboxService: OutboxService,
    private readonly hrEventsGateway: HrEventsGateway,
  ) {}

  /**
   * Get stored analysis result for a CV document.
   * Verifies ownership and returns the result in the requested language.
   * Returns metadata about whether a fallback language was used.
   */
  async getAnalysis(
    userId: string,
    fileId: string,
    language: string = 'en',
  ): Promise<AnalysisResponse> {
    // Verify CV exists and belongs to user
    await this.verifyCvOwnership(userId, fileId);

    // Query for stored analysis result in requested language
    const analysisRow = await this.cvRepo.findAnalysis(
      fileId,
      userId,
      language,
    );

    if (analysisRow) {
      return {
        data: analysisRow.analysis_data as unknown as CvAnalysisResult,
        actualLanguage: language,
        isFallback: false,
      };
    }

    // If preferred language not available, try the other language (legacy data)
    const fallbackLang = language === 'en' ? 'vi' : 'en';
    const fallbackRow = await this.cvRepo.findAnalysis(
      fileId,
      userId,
      fallbackLang,
    );

    if (fallbackRow) {
      return {
        data: fallbackRow.analysis_data as unknown as CvAnalysisResult,
        actualLanguage: fallbackLang,
        isFallback: true,
      };
    }

    throw new NotFoundException(
      'Analysis has not been performed for this CV document.',
    );
  }

  /**
   * Trigger on-demand CV analysis by publishing an event via the outbox.
   */
  async triggerAnalysis(
    userId: string,
    fileId: string,
    jdId?: string,
  ): Promise<void> {
    // Verify CV exists and belongs to user
    await this.verifyCvOwnership(userId, fileId);

    const client = await this.db.getClient();

    try {
      await client.query('BEGIN');

      await this.outboxService.publishEvent(client, {
        aggregateType: 'cv_analysis',
        aggregateId: fileId,
        eventType: 'cv.analyze.requested',
        topic: 'cv.analyze.requested',
        payload: {
          userId,
          fileId,
          jdId: jdId ?? null,
        },
      });

      await client.query('COMMIT');

      // Emit progress event for analysis start
      this.emitCvAnalysisProgress({
        fileId,
        userId,
        status: 'processing',
        progress: 10,
        message: 'Starting CV analysis...',
      });

      this.logger.log(
        `Analysis triggered for user ${userId}, fileId ${fileId}`,
      );
    } catch (error) {
      await client.query('ROLLBACK');
      // Emit failure event
      this.emitCvAnalysisProgress({
        fileId,
        userId,
        status: 'failed',
        progress: 0,
        message: `Failed to start analysis: ${error instanceof Error ? error.message : String(error)}`,
      });
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * Verify that the CV document exists and belongs to the requesting user.
   * Throws NotFoundException if CV doesn't exist, ForbiddenException if not owner.
   */
  private async verifyCvOwnership(
    userId: string,
    fileId: string,
  ): Promise<void> {
    const owner = await this.cvRepo.getOwner(fileId);

    if (owner === null) {
      throw new NotFoundException('CV document not found.');
    }

    if (owner !== userId) {
      throw new ForbiddenException(
        'You do not have permission to access this CV document.',
      );
    }
  }

  /**
   * Get the structured_data for a CV document from the cv_processed results.
   */
  private async getCvStructuredData(
    fileId: string,
  ): Promise<Record<string, string[]>> {
    // Try to get from cv_structured_data table
    const result = await this.db.query(
      'SELECT structured_data FROM cv_structured_data WHERE file_id = $1',
      [fileId],
    );

    if (result.rows.length > 0) {
      return result.rows[0].structured_data;
    }

    // Fallback: try to reconstruct from analysis_data if available
    const analysisResult = await this.db.query(
      'SELECT analysis_data FROM cv_analysis_results WHERE file_id = $1 LIMIT 1',
      [fileId],
    );

    if (analysisResult.rows.length === 0) {
      throw new NotFoundException(
        'CV has not been processed yet. Please upload and wait for processing to complete.',
      );
    }

    // If we have analysis but no structured data, we need to trigger reprocessing
    throw new NotFoundException(
      'CV structured data not available. Please re-upload the CV.',
    );
  }

  /**
   * Match CV against actual JD text using LLM + RAG.
   * Publishes event to AI service for processing, then returns result.
   */
  async matchByJdText(
    userId: string,
    fileId: string,
    jdText: string,
    language: string = 'en',
  ): Promise<Record<string, unknown>> {
    await this.verifyCvOwnership(userId, fileId);

    const client = await this.db.getClient();
    try {
      await client.query('BEGIN');

      await this.outboxService.publishEvent(client, {
        aggregateType: 'cv_analysis',
        aggregateId: fileId,
        eventType: 'cv.jd_match.requested',
        topic: 'cv.jd_match.requested',
        payload: {
          userId,
          fileId,
          mode: 'by_jd_text',
          jdText,
          language,
        },
      });

      await client.query('COMMIT');

      // Emit progress event for JD match start
      this.emitCvAnalysisProgress({
        fileId,
        userId,
        status: 'processing',
        progress: 15,
        message: `Starting JD match analysis (${jdText.length} chars)...`,
      });

      this.logger.log(
        `JD match (by_jd_text) triggered: user=${userId}, file=${fileId}, ` +
          `jd_length=${jdText.length}`,
      );

      return {
        message: 'JD match analysis triggered.',
        mode: 'by_jd_text',
        jdTextLength: jdText.length,
      };
    } catch (error) {
      await client.query('ROLLBACK');
      // Emit failure event
      this.emitCvAnalysisProgress({
        fileId,
        userId,
        status: 'failed',
        progress: 0,
        message: `Failed to start JD match: ${error instanceof Error ? error.message : String(error)}`,
      });
      throw error;
    } finally {
      client.release();
    }
  }

  private emitCvAnalysisProgress(payload: CvAnalysisProgressPayload): void {
    try {
      this.hrEventsGateway.emitCvAnalysisProgress(payload);
    } catch (error) {
      this.logger.warn(`Failed to emit CV analysis progress: ${error}`);
    }
  }

  /**
   * Get stored JD match result for a CV document.
   * Includes `language` from the row so clients can skip rematch when locale matches.
   */
  async getJdMatchResult(
    userId: string,
    fileId: string,
  ): Promise<Record<string, unknown> | null> {
    await this.verifyCvOwnership(userId, fileId);

    return this.cvRepo.findJdMatchResult(fileId, userId);
  }

  /**
   * Resolve the campaign + JD text linked to this CV (via campaign_candidates
   * or cv_import_items). Used so HR never has to re-paste the campaign JD.
   */
  async getCampaignJdContext(
    userId: string,
    fileId: string,
  ): Promise<{
    campaign_id: string | null;
    campaign_title: string | null;
    jd_id: string | null;
    jd_text: string | null;
    has_jd: boolean;
  }> {
    await this.verifyCvOwnership(userId, fileId);

    const result = await this.db.query(
      `SELECT c.id AS campaign_id, c.title AS campaign_title,
              c.job_description_id AS jd_id,
              jd.description_text AS jd_text
       FROM campaign_candidates cc
       JOIN campaigns c ON c.id = cc.campaign_id
       LEFT JOIN job_descriptions jd ON jd.id = c.job_description_id
       WHERE cc.cv_document_id = $1
       UNION ALL
       SELECT c.id, c.title, c.job_description_id, jd.description_text
       FROM cv_import_items i
       JOIN campaigns c ON c.id = i.campaign_id
       LEFT JOIN job_descriptions jd ON jd.id = c.job_description_id
       WHERE i.cv_document_id = $1
       LIMIT 1`,
      [fileId],
    );

    if (result.rows.length === 0) {
      return {
        campaign_id: null,
        campaign_title: null,
        jd_id: null,
        jd_text: null,
        has_jd: false,
      };
    }

    const row = result.rows[0];
    const jdText =
      typeof row.jd_text === 'string' && row.jd_text.trim().length > 0
        ? row.jd_text.trim()
        : null;

    return {
      campaign_id: row.campaign_id ?? null,
      campaign_title: row.campaign_title ?? null,
      jd_id: row.jd_id ?? null,
      jd_text: jdText,
      has_jd: Boolean(jdText),
    };
  }

  /**
   * Match this CV against the JD already stored on its campaign.
   */
  async matchAgainstCampaignJd(
    userId: string,
    fileId: string,
    language: string = 'en',
  ): Promise<Record<string, unknown>> {
    const ctx = await this.getCampaignJdContext(userId, fileId);
    if (!ctx.jd_text) {
      throw new NotFoundException(
        'No job description is linked to this CV via a campaign.',
      );
    }
    return this.matchByJdText(userId, fileId, ctx.jd_text, language);
  }
}
