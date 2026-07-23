import {
  Injectable,
  NotFoundException,
  Inject,
} from '@nestjs/common';
import { Pool } from 'pg';
import { Client as MinioClient } from 'minio';
import { randomUUID } from 'crypto';
import { PG_POOL } from './pg.provider';
import { MINIO_CLIENT, MINIO_PRESIGN_CLIENT } from './minio.provider';
import {
  FileMetadata,
  PresignedUrlResponse,
  DownloadUrlResponse,
} from './interfaces';

const BUCKET_NAME = 'interview-platform';
const PRESIGNED_URL_EXPIRY_SECONDS = 900; // 15 minutes

@Injectable()
export class FileService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(MINIO_CLIENT) private readonly minioClient: MinioClient,
    @Inject(MINIO_PRESIGN_CLIENT)
    private readonly presignClient: MinioClient,
  ) {}

  /**
   * Generate a structured MinIO path for a user's CV file.
   * Convention: s3://interview-platform/users/{userId}/cvs/{fileId}.pdf
   */
  generateMinioPath(userId: string, fileId: string): string {
    return `users/${userId}/cvs/${fileId}.pdf`;
  }

  /**
   * Org-scoped path for HR-imported candidate CVs.
   */
  generateOrgCvPath(
    organizationId: string,
    candidateId: string,
    fileId: string,
  ): string {
    return `orgs/${organizationId}/candidates/${candidateId}/cvs/${fileId}.pdf`;
  }

  buildOrgCvMinioPath(
    organizationId: string,
    candidateId: string,
    fileId: string,
  ): string {
    return `s3://${BUCKET_NAME}/${this.generateOrgCvPath(
      organizationId,
      candidateId,
      fileId,
    )}`;
  }

  generateImportBatchPath(
    organizationId: string,
    batchId: string,
    fileId: string,
  ): string {
    return `orgs/${organizationId}/imports/${batchId}/${fileId}.pdf`;
  }

  /**
   * Generate the full S3-style path with bucket prefix.
   */
  generateFullPath(userId: string, fileId: string): string {
    return `s3://${BUCKET_NAME}/${this.generateMinioPath(userId, fileId)}`;
  }

  /**
   * Generate a true presigned PUT URL for uploading a CV (private bucket).
   */
  async generateUploadUrl(userId: string): Promise<PresignedUrlResponse> {
    const fileId = randomUUID();
    const objectName = this.generateMinioPath(userId, fileId);

    const signed = await this.presignClient.presignedPutObject(
      BUCKET_NAME,
      objectName,
      PRESIGNED_URL_EXPIRY_SECONDS,
    );

    return {
      upload_url: signed,
      file_id: fileId,
      minio_path: `s3://${BUCKET_NAME}/${objectName}`,
      expires_in_seconds: PRESIGNED_URL_EXPIRY_SECONDS,
    };
  }

  /**
   * Presigned PUT for org-owned candidate CV uploads.
   */
  async generateOrgUploadUrl(
    organizationId: string,
    candidateId: string,
  ): Promise<PresignedUrlResponse> {
    const fileId = randomUUID();
    const objectName = this.generateOrgCvPath(
      organizationId,
      candidateId,
      fileId,
    );

    const signed = await this.presignClient.presignedPutObject(
      BUCKET_NAME,
      objectName,
      PRESIGNED_URL_EXPIRY_SECONDS,
    );

    return {
      upload_url: signed,
      file_id: fileId,
      minio_path: `s3://${BUCKET_NAME}/${objectName}`,
      expires_in_seconds: PRESIGNED_URL_EXPIRY_SECONDS,
    };
  }

  async generateImportBatchUploadUrl(
    organizationId: string,
    batchId: string,
  ): Promise<PresignedUrlResponse> {
    const fileId = randomUUID();
    const objectName = this.generateImportBatchPath(
      organizationId,
      batchId,
      fileId,
    );
    const signed = await this.presignClient.presignedPutObject(
      BUCKET_NAME,
      objectName,
      PRESIGNED_URL_EXPIRY_SECONDS,
    );
    return {
      upload_url: signed,
      file_id: fileId,
      minio_path: `s3://${BUCKET_NAME}/${objectName}`,
      expires_in_seconds: PRESIGNED_URL_EXPIRY_SECONDS,
    };
  }

  buildImportBatchMinioPath(
    organizationId: string,
    batchId: string,
    fileId: string,
  ): string {
    const objectName = this.generateImportBatchPath(
      organizationId,
      batchId,
      fileId,
    );
    return `s3://${BUCKET_NAME}/${objectName}`;
  }

  /**
   * Generate a true presigned GET URL for downloading a CV file.
   */
  async generateDownloadUrl(
    userId: string,
    fileId: string,
  ): Promise<DownloadUrlResponse> {
    const result = await this.pool.query(
      'SELECT * FROM cv_documents WHERE id = $1 AND user_id = $2',
      [fileId, userId],
    );

    if (result.rows.length === 0) {
      throw new NotFoundException('File metadata not found');
    }

    const metadata = result.rows[0] as FileMetadata;
    const objectName = this.objectNameFromMetadata(metadata, userId, fileId);

    try {
      await this.minioClient.statObject(BUCKET_NAME, objectName);
    } catch (error: unknown) {
      const minioError = error as { code?: string };
      if (minioError.code === 'NotFound') {
        throw new NotFoundException('File does not exist in storage');
      }
      throw error;
    }

    const signed = await this.presignClient.presignedGetObject(
      BUCKET_NAME,
      objectName,
      PRESIGNED_URL_EXPIRY_SECONDS,
    );

    return {
      download_url: signed,
      file_id: metadata.id,
      minio_path: metadata.minio_path,
      expires_in_seconds: PRESIGNED_URL_EXPIRY_SECONDS,
    };
  }

  /**
   * Presigned GET by object path (used by HR review / media).
   */
  async generatePresignedGet(objectName: string): Promise<string> {
    const signed = await this.presignClient.presignedGetObject(
      BUCKET_NAME,
      objectName,
      PRESIGNED_URL_EXPIRY_SECONDS,
    );
    return signed;
  }

  private objectNameFromMetadata(
    metadata: FileMetadata,
    userId: string,
    fileId: string,
  ): string {
    const path = metadata.minio_path ?? '';
    if (path.startsWith(`s3://${BUCKET_NAME}/`)) {
      return path.slice(`s3://${BUCKET_NAME}/`.length);
    }
    return this.generateMinioPath(userId, fileId);
  }

  /**
   * Store file metadata in PostgreSQL after a successful upload.
   */
  async confirmUpload(
    userId: string,
    fileId: string,
    fileSize: number,
  ): Promise<FileMetadata> {
    const minioPath = this.generateFullPath(userId, fileId);

    const result = await this.pool.query(
      `INSERT INTO cv_documents (id, user_id, minio_path, file_size, upload_timestamp)
       VALUES ($1, $2, $3, $4, NOW())
       RETURNING *`,
      [fileId, userId, minioPath, fileSize],
    );

    return result.rows[0] as FileMetadata;
  }

  /**
   * Confirm org-scoped CV upload with optional candidate linkage.
   */
  async confirmOrgUpload(params: {
    fileId: string;
    userId: string;
    organizationId: string;
    candidateId: string;
    fileSize: number;
    originalFilename?: string;
  }): Promise<FileMetadata> {
    const objectName = this.generateOrgCvPath(
      params.organizationId,
      params.candidateId,
      params.fileId,
    );
    const minioPath = `s3://${BUCKET_NAME}/${objectName}`;

    const result = await this.pool.query(
      `INSERT INTO cv_documents (
         id, user_id, organization_id, candidate_id, minio_path,
         original_filename, file_size, upload_timestamp
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, NOW())
       RETURNING *`,
      [
        params.fileId,
        params.userId,
        params.organizationId,
        params.candidateId,
        minioPath,
        params.originalFilename ?? null,
        params.fileSize,
      ],
    );

    return result.rows[0] as FileMetadata;
  }

  /**
   * Delete object from MinIO (best-effort). Accepts either a bare object
   * name or a full `s3://bucket/...` path as stored in cv_documents.
   */
  async deleteObject(objectNameOrPath: string): Promise<void> {
    const prefix = `s3://${BUCKET_NAME}/`;
    const objectName = objectNameOrPath.startsWith(prefix)
      ? objectNameOrPath.slice(prefix.length)
      : objectNameOrPath;
    try {
      await this.minioClient.removeObject(BUCKET_NAME, objectName);
    } catch (error: unknown) {
      const minioError = error as { code?: string };
      if (minioError.code !== 'NotFound') {
        throw error;
      }
    }
  }

  /**
   * Retrieve file metadata by file ID and user ID.
   */
  async getFileMetadata(
    userId: string,
    fileId: string,
  ): Promise<FileMetadata> {
    const result = await this.pool.query(
      'SELECT * FROM cv_documents WHERE id = $1 AND user_id = $2',
      [fileId, userId],
    );

    if (result.rows.length === 0) {
      throw new NotFoundException('File not found');
    }

    return result.rows[0] as FileMetadata;
  }
}
