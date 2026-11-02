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
  CandidateRepository,
  CvImportRepository,
  CvRepository,
  TransactionManager,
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
    private readonly tx: TransactionManager,
    private readonly cvRepo: CvRepository,
    private readonly cvImports: CvImportRepository,
    private readonly candidates: CandidateRepository,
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

    const cvDocument = (await this.tx.execute(async (client) => {
      // Insert CV metadata
      const doc = await this.cvRepo.insertUploadedDocument(client, {
        id: fileId,
        userId,
        minioPath,
        originalFilename: originalFilename || null,
        fileSize: size,
      });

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

      return doc;
    })) as unknown as CvDocument;

    this.logger.log(`CV upload confirmed for user ${userId}, fileId ${fileId}`);

    return cvDocument;
  }

  /**
   * Get a CV document by its ID for a specific user.
   */
  async getCvDocument(userId: string, fileId: string): Promise<CvDocument> {
    const document = await this.cvRepo.findAccessibleDocument(fileId, userId);

    if (!document) {
      throw new NotFoundException('CV document not found');
    }

    return document as unknown as CvDocument;
  }

  /**
   * List a user's CV documents, newest first, one bounded page at a time.
   */
  async listCvDocuments(
    userId: string,
    pageQuery: PageQuery = {},
  ): Promise<CvDocument[]> {
    const { limit, offset } = resolvePage(pageQuery, CV_LIST_PAGE);
    const rows = await this.cvRepo.listByUser(userId, limit, offset);

    return rows as unknown as CvDocument[];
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
      const row = await this.cvImports.findCampaignContextByCvDocument(fileId);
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
    const item = await this.cvImports.findItemByCvDocument(fileId);
    if (!item) return;

    const extracted = extractContactFromStructured(structuredData);
    const skills = extractSkillsFromStructured(structuredData);

    let status =
      extracted.email && extracted.fullName ? 'ready' : 'needs_review';

    const campaignId = ctx.campaignId ?? item.campaign_id;
    if (extracted.email && campaignId) {
      if (await this.candidates.hasEmailInCampaign(campaignId, extracted.email))
        status = 'duplicate';
    }

    await this.cvImports.applyExtractionResult({
      itemId: item.id,
      status,
      email: extracted.email || null,
      fullName: extracted.fullName || null,
      phone: extracted.phone || null,
      skills,
      structuredPreview: JSON.stringify(structuredData),
    });
  }
}
