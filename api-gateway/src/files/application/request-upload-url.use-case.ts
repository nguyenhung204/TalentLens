import { Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'crypto';
import {
  type UploadTarget,
  uploadTargetObjectName,
} from '../domain/storage-paths';
import { PresignedUrlResponse } from '../interfaces';
import { OBJECT_STORE, type ObjectStorePort } from './ports';

/**
 * Mint a file id and a presigned PUT URL for a browser upload. One use-case
 * serves the three upload targets (user CV, org candidate CV, import batch);
 * only the object-naming convention differs.
 */
@Injectable()
export class RequestUploadUrlUseCase {
  constructor(@Inject(OBJECT_STORE) private readonly store: ObjectStorePort) {}

  async execute(target: UploadTarget): Promise<PresignedUrlResponse> {
    const fileId = randomUUID();
    const objectName = uploadTargetObjectName(target, fileId);
    return this.store.presignUpload(fileId, objectName);
  }
}
