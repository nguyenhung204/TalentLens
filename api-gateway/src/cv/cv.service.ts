import {
  Injectable,
  Inject,
  BadRequestException,
  NotFoundException,
  Logger,
} from '@nestjs/common';
import { Pool } from 'pg';
import { FileService } from '../files/file.service';
import { OutboxService } from '../outbox/outbox.service';
import { PG_POOL } from './pg.provider';
import { CvDocument, CvUploadResponse, CvProcessedEvent } from './interfaces';

const MAX_FILE_SIZE_BYTES = 10 * 1024 * 1024; // 10MB
const ALLOWED_EXTENSION = '.pdf';

@Injectable()
export class CvService {
  private readonly logger = new Logger(CvService.name);

  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    private readonly fileService: FileService,
    private readonly outboxService: OutboxService,
  ) {
    // Ensure original_filename column exists (handles existing DBs)
    this.pool.query(
      `ALTER TABLE cv_documents ADD COLUMN IF NOT EXISTS original_filename VARCHAR(255)`,
    ).catch(() => { /* column already exists or table not ready yet */ });
  }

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

    if (fileSize > MAX_FILE_SIZE_BYTES) {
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

    if (fileSize > MAX_FILE_SIZE_BYTES) {
      throw new BadRequestException(
        'File size exceeds maximum allowed size of 10MB.',
      );
    }

    const minioPath = this.fileService.generateFullPath(userId, fileId);
    const client = await this.pool.connect();

    try {
      await client.query('BEGIN');

      // Insert CV metadata
      const insertResult = await client.query(
        `INSERT INTO cv_documents (id, user_id, minio_path, original_filename, file_size, upload_timestamp)
         VALUES ($1, $2, $3, $4, $5, NOW())
         RETURNING *`,
        [fileId, userId, minioPath, originalFilename || null, fileSize],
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
          size: fileSize,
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
    const result = await this.pool.query(
      'SELECT * FROM cv_documents WHERE id = $1 AND user_id = $2',
      [fileId, userId],
    );

    if (result.rows.length === 0) {
      throw new NotFoundException('CV document not found');
    }

    return result.rows[0] as CvDocument;
  }

  /**
   * List all CV documents for a user.
   */
  async listCvDocuments(userId: string): Promise<CvDocument[]> {
    const result = await this.pool.query(
      'SELECT * FROM cv_documents WHERE user_id = $1 ORDER BY created_at DESC',
      [userId],
    );

    return result.rows as CvDocument[];
  }

  /**
   * Handle a cv.processed event from the AI Service.
   * Updates the processing_status to 'processed' and stores the structured_data.
   */
  async handleCvProcessedEvent(event: CvProcessedEvent): Promise<void> {
    const { fileId, structuredData } = event;

    const result = await this.pool.query(
      `UPDATE cv_documents
       SET processing_status = 'processed',
           structured_data = $1
       WHERE id = $2`,
      [JSON.stringify(structuredData), fileId],
    );

    if (result.rowCount === 0) {
      this.logger.warn(
        `Received cv.processed event for unknown fileId: ${fileId}`,
      );
      return;
    }

    this.logger.log(`CV processed event handled for fileId: ${fileId}`);
  }
}
