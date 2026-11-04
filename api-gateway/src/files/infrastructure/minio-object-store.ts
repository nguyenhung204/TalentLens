import { Inject, Injectable } from '@nestjs/common';
import { Client as MinioClient } from 'minio';
import type { ObjectStorePort } from '../application/ports';
import {
  BUCKET_NAME,
  PRESIGNED_URL_EXPIRY_SECONDS,
  toMinioPath,
} from '../domain/storage-paths';
import type { PresignedUrlResponse } from '../interfaces';
import { MINIO_CLIENT, MINIO_PRESIGN_CLIENT } from '../minio.provider';
import {
  type UploadPolicy,
  type UploadedObject,
  verifyUploadedObject,
} from '../uploaded-object';

/**
 * ObjectStorePort over the two MinIO clients: `minioClient` talks to the
 * in-cluster endpoint (stat/remove), `presignClient` signs URLs against the
 * browser-facing host (the host is part of the V4 signature).
 */
@Injectable()
export class MinioObjectStore implements ObjectStorePort {
  constructor(
    @Inject(MINIO_CLIENT) private readonly minioClient: MinioClient,
    @Inject(MINIO_PRESIGN_CLIENT)
    private readonly presignClient: MinioClient,
  ) {}

  async presignUpload(
    fileId: string,
    objectName: string,
  ): Promise<PresignedUrlResponse> {
    const signed = await this.presignClient.presignedPutObject(
      BUCKET_NAME,
      objectName,
      PRESIGNED_URL_EXPIRY_SECONDS,
    );
    return {
      upload_url: signed,
      file_id: fileId,
      minio_path: toMinioPath(objectName),
      expires_in_seconds: PRESIGNED_URL_EXPIRY_SECONDS,
    };
  }

  async presignGet(objectName: string): Promise<string> {
    return this.presignClient.presignedGetObject(
      BUCKET_NAME,
      objectName,
      PRESIGNED_URL_EXPIRY_SECONDS,
    );
  }

  async exists(objectName: string): Promise<boolean> {
    try {
      await this.minioClient.statObject(BUCKET_NAME, objectName);
      return true;
    } catch (error: unknown) {
      const minioError = error as { code?: string };
      if (minioError.code === 'NotFound') {
        return false;
      }
      throw error;
    }
  }

  async remove(objectName: string): Promise<void> {
    try {
      await this.minioClient.removeObject(BUCKET_NAME, objectName);
    } catch (error: unknown) {
      const minioError = error as { code?: string };
      if (minioError.code !== 'NotFound') {
        throw error;
      }
    }
  }

  async verify(
    objectName: string,
    policy: UploadPolicy,
  ): Promise<UploadedObject> {
    return verifyUploadedObject(
      this.minioClient,
      BUCKET_NAME,
      objectName,
      policy,
    );
  }
}
