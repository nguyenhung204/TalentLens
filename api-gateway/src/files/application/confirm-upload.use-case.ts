import { Inject, Injectable } from '@nestjs/common';
import { CvRepository } from '../../database';
import {
  orgCvMinioPath,
  orgCvObjectName,
  toObjectName,
  userCvMinioPath,
} from '../domain/storage-paths';
import { FileMetadata } from '../interfaces';
import { CV_UPLOAD_POLICY } from '../uploaded-object';
import { OBJECT_STORE, type ObjectStorePort } from './ports';

export interface OrgUploadParams {
  fileId: string;
  userId: string;
  organizationId: string;
  candidateId: string;
  /** The client's claim; never persisted (the stored size comes from MinIO). */
  fileSize: number;
  originalFilename?: string;
}

export type ConfirmUploadInput =
  | {
      kind: 'user-cv';
      userId: string;
      fileId: string;
      /** The client's claim; never persisted (the stored size comes from MinIO). */
      declaredSize: number;
    }
  | ({ kind: 'org-cv' } & OrgUploadParams);

/**
 * Record a finished browser upload in cv_documents. The object is verified
 * against the CV policy BEFORE the insert (a rejected object is deleted and
 * the confirm fails with 400); the persisted size is the one MinIO reports.
 */
@Injectable()
export class ConfirmUploadUseCase {
  constructor(
    private readonly cvRepo: CvRepository,
    @Inject(OBJECT_STORE) private readonly store: ObjectStorePort,
  ) {}

  async execute(input: ConfirmUploadInput): Promise<FileMetadata> {
    if (input.kind === 'user-cv') {
      const minioPath = userCvMinioPath(input.userId, input.fileId);
      const { size } = await this.store.verify(
        toObjectName(minioPath),
        CV_UPLOAD_POLICY,
      );
      const row = await this.cvRepo.insertUserDocument({
        id: input.fileId,
        userId: input.userId,
        minioPath,
        fileSize: size,
      });
      return row as unknown as FileMetadata;
    }

    const objectName = orgCvObjectName(
      input.organizationId,
      input.candidateId,
      input.fileId,
    );
    const minioPath = orgCvMinioPath(
      input.organizationId,
      input.candidateId,
      input.fileId,
    );
    const { size } = await this.store.verify(objectName, CV_UPLOAD_POLICY);
    const row = await this.cvRepo.insertOrgScopedDocument({
      id: input.fileId,
      userId: input.userId,
      organizationId: input.organizationId,
      candidateId: input.candidateId,
      minioPath,
      originalFilename: input.originalFilename ?? null,
      fileSize: size,
    });
    return row as unknown as FileMetadata;
  }
}
