import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { CvRepository } from '../../database';
import {
  objectNameFromMetadata,
  PRESIGNED_URL_EXPIRY_SECONDS,
} from '../domain/storage-paths';
import { DownloadUrlResponse, FileMetadata } from '../interfaces';
import { OBJECT_STORE, type ObjectStorePort } from './ports';

/**
 * Presigned GET for one of the user's CV files. 404 when the row does not
 * belong to the user or the object is gone from storage (checked in that
 * order; the URL is only signed for an object that exists).
 */
@Injectable()
export class GetDownloadUrlUseCase {
  constructor(
    private readonly cvRepo: CvRepository,
    @Inject(OBJECT_STORE) private readonly store: ObjectStorePort,
  ) {}

  async execute(userId: string, fileId: string): Promise<DownloadUrlResponse> {
    const row = await this.cvRepo.findByIdAndUser(fileId, userId);
    if (!row) {
      throw new NotFoundException('File metadata not found');
    }

    const metadata = row as unknown as FileMetadata;
    const objectName = objectNameFromMetadata(
      metadata.minio_path,
      userId,
      fileId,
    );

    if (!(await this.store.exists(objectName))) {
      throw new NotFoundException('File does not exist in storage');
    }

    const signed = await this.store.presignGet(objectName);
    return {
      download_url: signed,
      file_id: metadata.id,
      minio_path: metadata.minio_path,
      expires_in_seconds: PRESIGNED_URL_EXPIRY_SECONDS,
    };
  }
}
