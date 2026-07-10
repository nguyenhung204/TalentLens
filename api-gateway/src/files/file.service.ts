import {
  Injectable,
  NotFoundException,
  Inject,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Pool } from 'pg';
import { Client as MinioClient } from 'minio';
import { randomUUID } from 'crypto';
import { PG_POOL } from './pg.provider';
import { MINIO_CLIENT } from './minio.provider';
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
    private readonly configService: ConfigService,
  ) {}

  /**
   * Generate a structured MinIO path for a user's CV file.
   * Convention: s3://interview-platform/users/{userId}/cvs/{fileId}.pdf
   */
  generateMinioPath(userId: string, fileId: string): string {
    return `users/${userId}/cvs/${fileId}.pdf`;
  }

  /**
   * Generate the full S3-style path with bucket prefix.
   * Returns: s3://interview-platform/users/{userId}/cvs/{fileId}.pdf
   */
  generateFullPath(userId: string, fileId: string): string {
    return `s3://${BUCKET_NAME}/${this.generateMinioPath(userId, fileId)}`;
  }

  /**
   * Generate upload URL for a CV file.
   * Bucket is public — no signature needed, just direct PUT URL.
   */
  async generateUploadUrl(userId: string): Promise<PresignedUrlResponse> {
    const fileId = randomUUID();
    const objectName = this.generateMinioPath(userId, fileId);
    const publicHost = this.configService.get<string>('MINIO_PUBLIC_HOST') ?? 'localhost';
    const port = this.configService.get<string>('MINIO_PORT') ?? '9000';

    const uploadUrl = `http://${publicHost}:${port}/${BUCKET_NAME}/${objectName}`;

    return {
      upload_url: uploadUrl,
      file_id: fileId,
      minio_path: `s3://${BUCKET_NAME}/${objectName}`,
      expires_in_seconds: PRESIGNED_URL_EXPIRY_SECONDS,
    };
  }

  /**
   * Generate a presigned URL for downloading a CV file.
   * Verifies the file exists in MinIO before generating the URL.
   * Throws NotFoundException if the file does not exist.
   */
  async generateDownloadUrl(
    userId: string,
    fileId: string,
  ): Promise<DownloadUrlResponse> {
    // Look up metadata in PostgreSQL
    const result = await this.pool.query(
      'SELECT * FROM cv_documents WHERE id = $1 AND user_id = $2',
      [fileId, userId],
    );

    if (result.rows.length === 0) {
      throw new NotFoundException('File metadata not found');
    }

    const metadata = result.rows[0] as FileMetadata;
    const objectName = this.generateMinioPath(userId, fileId);

    // Verify the file exists in MinIO
    try {
      await this.minioClient.statObject(BUCKET_NAME, objectName);
    } catch (error: unknown) {
      const minioError = error as { code?: string };
      if (minioError.code === 'NotFound') {
        throw new NotFoundException(
          'File does not exist in storage',
        );
      }
      throw error;
    }

    const publicHost = this.configService.get<string>('MINIO_PUBLIC_HOST') ?? 'localhost';
    const port = this.configService.get<string>('MINIO_PORT') ?? '9000';
    const downloadUrl = `http://${publicHost}:${port}/${BUCKET_NAME}/${objectName}`;

    return {
      download_url: downloadUrl,
      file_id: metadata.id,
      minio_path: metadata.minio_path,
      expires_in_seconds: PRESIGNED_URL_EXPIRY_SECONDS,
    };
  }

  /**
   * Store file metadata in PostgreSQL after a successful upload.
   * Records minio_path, file_size, and upload_timestamp.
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
