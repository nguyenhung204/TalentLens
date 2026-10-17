import {
  Injectable,
  BadRequestException,
  NotFoundException,
  Logger,
} from '@nestjs/common';
import { FileService } from '../files/file.service';
import { MAX_CV_UPLOAD_BYTES } from '../files/uploaded-object';
import { OutboxService } from '../outbox/outbox.service';
import { CvDocument, CvUploadResponse, CvProcessedEvent } from './interfaces';
import {
  extractContactFromStructured,
  extractSkillsFromStructured,
} from './cv-contact.util';
import {
  DatabaseService,
  CvRepository,
  PageBounds,
  PageQuery,
  resolvePage,
} from '../database';
import {
  HrEventsGateway,
  CvAnalysisProgressPayload,
} from '../realtime/hr-events.gateway';

const ALLOWED_EXTENSION = '.pdf';
const CV_LIST_PAGE: PageBounds = { defaultLimit: 100, maxLimit: 500 };

@Injectable()
export class CvService {
  private readonly logger = new Logger(CvService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly cvRepo: CvRepository,
    private readonly fileService: FileService,
    private readonly outboxService: OutboxService,
    private readonly hrEventsGateway: HrEventsGateway,
  ) {}

  /**
   * Validate file format and size before generating a presigned URL.
   * - Only PDF files are accepted
   * - Maximum file size: 10MB
   */
  validateUploadRequest(filename: string, fileSize: number): void {
    if (!filename.toLowerCase().endsWith(ALLOWED_EXTENSION)) {
      throw new BadRequestException(
        'Invalid file format. Only PDF files are accepted.',
      );
    }

    if (fileSize <= 0) {
      throw new BadRequestException('File size must be greater than 0.');
    }

    if (fileSize > MAX_CV_UPLOAD_BYTES) {
      throw new BadRequestException(
        `File size exceeds maximum allowed size of 10MB.`,
      );
    }
  }

  /**
   * Generate a presigned URL for uploading a CV file.
   * Validates format and size constraints before generating the URL.
   */
  async requestUpload(
    userId: string,
    filename: string,
    fileSize: number,
  ): Promise<CvUploadResponse> {
    this.validateUploadRequest(filename, fileSize);

    const presignedUrlResponse =
      await this.fileService.generateUploadUrl(userId);

    return {
      upload_url: presignedUrlResponse.upload_url,
      file_id: presignedUrlResponse.file_id,
      minio_path: presignedUrlResponse.minio_path,
      expires_in_seconds: presignedUrlResponse.expires_in_seconds,
    };
  }

  /**
   * Confirm a CV upload: store metadata in PostgreSQL and write a
   * cv.uploaded event to the outbox within a single transaction.
   * This guarantees at-least-once delivery of the event.
   */
  async confirmUpload(
    userId: string,
    fileId: string,
    fileSize: number,
    originalFilename?: string,
  ): Promise<CvDocument> {
    if (fileSize <= 0) {
      throw new BadRequestException('File size must be greater than 0.');
    }

    if (fileSize > MAX_CV_UPLOAD_BYTES) {
      throw new BadRequestException(
        'File size exceeds maximum allowed size of 10MB.',
      );
    }

    const minioPath = this.fileService.generateFullPath(userId, fileId);
    // The declared size is only a fast pre-check; the stored object decides.
    const { size } = await this.fileService.verifyUpload(minioPath);
    const client = await this.db.getClient();

    try {
      await client.query('BEGIN');

      // Insert CV metadata
      const insertResult = await client.query(
        `INSERT INTO cv_documents (id, user_id, minio_path, original_filename, file_size, upload_timestamp)
         VALUES ($1, $2, $3, $4, $5, NOW())
         RETURNING *`,
        [fileId, userId, minioPath, originalFilename || null, size],
      );

      const cvDocument = insertResult.rows[0] as CvDocument;

      // Write cv.uploaded event to outbox within the same transaction
      await this.outboxService.publishEvent(client, {
        aggregateType: 'cv_document',
        aggregateId: fileId,
        eventType: 'cv.uploaded',
        topic: 'cv.uploaded',
        payload: {
          userId,
          fileId,
          minioPath,
          size,
        },
      });

      await client.query('COMMIT');

      this.logger.log(
        `CV upload confirmed for user ${userId}, fileId ${fileId}`,
      );

      return cvDocument;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * Get a CV document by its ID for a specific user.
   */
  async getCvDocument(userId: string, fileId: string): Promise<CvDocument> {
    const result = await this.db.query(
      `SELECT cv.* FROM cv_documents cv
       WHERE cv.id = $1
         AND (
           cv.user_id = $2
           OR EXISTS (
             SELECT 1 FROM organization_members om
             WHERE om.org_id = cv.organization_id AND om.user_id = $2
           )
         )`,
      [fileId, userId],
    );

    if (result.rows.length === 0) {
      throw new NotFoundException('CV document not found');
    }

    return result.rows[0] as CvDocument;
  }

  /**
   * List a user's CV documents, newest first, one bounded page at a time.
   */
  async listCvDocuments(
    userId: string,
    pageQuery: PageQuery = {},
  ): Promise<CvDocument[]> {
    const { limit, offset } = resolvePage(pageQuery, CV_LIST_PAGE);
    const result = await this.db.query(
      `SELECT * FROM cv_documents WHERE user_id = $1
       ORDER BY created_at DESC, id DESC LIMIT $2 OFFSET $3`,
      [userId, limit, offset],
    );

    return result.rows as CvDocument[];
  }

  /**
   * Handle a cv.processed event from the AI Service.
   *
   * Single source of truth for CV analysis WebSocket progress emissions —
   * the Kafka consumer (cv.consumer.ts) does NOT emit progress; all updates
   * flow through here so the frontend never sees duplicate or out-of-order
   * events for the same file.
   *
   * Campaign/candidate context is looked up from `cv_import_items` (the row
   * created when HR dropped the PDF in the wizard). If no import row exists
   * the event still reaches the user who uploaded via the `user:` room.
   */
  async handleCvProcessedEvent(event: CvProcessedEvent): Promise<void> {
    const { fileId, userId, structuredData } = event;

    // Best-effort context lookup. Swallowed on failure so a stale cv_import_items
    // row never blocks the main update path.
    const ctx = await this.lookupCvContext(fileId);

    this.emitCvAnalysisProgress({
      fileId,
      userId,
      candidateId: ctx.candidateId,
      campaignId: ctx.campaignId,
      status: 'processing',
      progress: 60,
      message: 'Storing extracted fields…',
    });

    await this.cvRepo.updateProcessingStatus(
      fileId,
      'processed',
      structuredData,
    );

    await this.handleImportItemUpdate(fileId, structuredData, ctx);

    this.logger.log(`CV processed event handled for fileId: ${fileId}`);

    this.emitCvAnalysisProgress({
      fileId,
      userId,
      candidateId: ctx.candidateId,
      campaignId: ctx.campaignId,
      status: 'completed',
      progress: 100,
      message: 'CV analysis completed',
      result: {
        extractedEmail:
          (structuredData.extracted_email as string | undefined) ?? null,
        extractedSkills:
          (structuredData.extracted_skills as string[] | undefined) ?? [],
      },
    });
  }

  private async lookupCvContext(
    fileId: string,
  ): Promise<{ candidateId: string | null; campaignId: string | null }> {
    try {
      // cv_import_items.campaign_id carries the campaign; candidate is found
      // via campaign_candidates keyed by the same cv_document_id.
      const itemRes = await this.db.query(
        `SELECT i.campaign_id, cc.candidate_id
         FROM cv_import_items i
         LEFT JOIN campaign_candidates cc
                ON cc.campaign_id = i.campaign_id
               AND cc.cv_document_id = i.cv_document_id
         WHERE i.cv_document_id = $1
         LIMIT 1`,
        [fileId],
      );
      const row = itemRes.rows[0];
      return {
        candidateId: row?.candidate_id ?? null,
        campaignId: row?.campaign_id ?? null,
      };
    } catch (error) {
      this.logger.warn(`CV context lookup failed for ${fileId}: ${error}`);
      return { candidateId: null, campaignId: null };
    }
  }

  private emitCvAnalysisProgress(payload: CvAnalysisProgressPayload): void {
    try {
      this.hrEventsGateway.emitCvAnalysisProgress(payload);
    } catch (error) {
      this.logger.warn(`Failed to emit CV analysis progress: ${error}`);
    }
  }

  private async handleImportItemUpdate(
    fileId: string,
    structuredData: Record<string, unknown>,
    ctx: { candidateId: string | null; campaignId: string | null },
  ): Promise<void> {
    const itemRes = await this.db.query(
      `SELECT * FROM cv_import_items WHERE cv_document_id = $1`,
      [fileId],
    );
    const item = itemRes.rows[0];
    if (!item) return;

    const extracted = extractContactFromStructured(structuredData);
    const skills = extractSkillsFromStructured(structuredData);

    let status =
      extracted.email && extracted.fullName ? 'ready' : 'needs_review';

    const campaignId = ctx.campaignId ?? item.campaign_id;
    if (extracted.email && campaignId) {
      const dup = await this.db.query(
        `SELECT 1 FROM candidates c
         JOIN campaign_candidates cc ON cc.candidate_id = c.id
         WHERE cc.campaign_id = $1 AND lower(c.email) = lower($2)`,
        [campaignId, extracted.email],
      );
      if (dup.rows[0]) status = 'duplicate';
    }

    await this.db.query(
      `UPDATE cv_import_items SET
         status = $1,
         extracted_email = $2,
         extracted_full_name = $3,
         extracted_phone = $4,
         extracted_skills = $5,
         structured_preview = $6,
         updated_at = NOW()
       WHERE id = $7`,
      [
        status,
        extracted.email || null,
        extracted.fullName || null,
        extracted.phone || null,
        skills,
        JSON.stringify(structuredData),
        item.id,
      ],
    );
  }
}
