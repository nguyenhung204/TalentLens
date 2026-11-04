import { Inject, Injectable } from '@nestjs/common';
import {
  ConfirmUploadUseCase,
  type OrgUploadParams,
} from './application/confirm-upload.use-case';
import { GetDownloadUrlUseCase } from './application/get-download-url.use-case';
import { GetFileMetadataUseCase } from './application/get-file-metadata.use-case';
import { OBJECT_STORE, type ObjectStorePort } from './application/ports';
import { RequestUploadUrlUseCase } from './application/request-upload-url.use-case';
import {
  importBatchMinioPath,
  importBatchObjectName,
  orgCvMinioPath,
  orgCvObjectName,
  toObjectName,
  userCvMinioPath,
  userCvObjectName,
} from './domain/storage-paths';
import {
  DownloadUrlResponse,
  FileMetadata,
  PresignedUrlResponse,
} from './interfaces';
import {
  CV_UPLOAD_POLICY,
  UploadPolicy,
  UploadedObject,
} from './uploaded-object';

/** Facade for callers (controller, cv, campaigns); only delegates. */
@Injectable()
export class FileService {
  constructor(
    private readonly requestUploadUrl: RequestUploadUrlUseCase,
    private readonly confirmUploadUseCase: ConfirmUploadUseCase,
    private readonly getDownloadUrl: GetDownloadUrlUseCase,
    private readonly getFileMetadataUseCase: GetFileMetadataUseCase,
    @Inject(OBJECT_STORE) private readonly store: ObjectStorePort,
  ) {}

  generateMinioPath(userId: string, fileId: string): string {
    return userCvObjectName(userId, fileId);
  }

  generateOrgCvPath(
    organizationId: string,
    candidateId: string,
    fileId: string,
  ): string {
    return orgCvObjectName(organizationId, candidateId, fileId);
  }

  buildOrgCvMinioPath(
    organizationId: string,
    candidateId: string,
    fileId: string,
  ): string {
    return orgCvMinioPath(organizationId, candidateId, fileId);
  }

  generateImportBatchPath(
    organizationId: string,
    batchId: string,
    fileId: string,
  ): string {
    return importBatchObjectName(organizationId, batchId, fileId);
  }

  generateFullPath(userId: string, fileId: string): string {
    return userCvMinioPath(userId, fileId);
  }

  async generateUploadUrl(userId: string): Promise<PresignedUrlResponse> {
    return this.requestUploadUrl.execute({ kind: 'user-cv', userId });
  }

  async generateOrgUploadUrl(
    organizationId: string,
    candidateId: string,
  ): Promise<PresignedUrlResponse> {
    return this.requestUploadUrl.execute({
      kind: 'org-cv',
      organizationId,
      candidateId,
    });
  }

  async generateImportBatchUploadUrl(
    organizationId: string,
    batchId: string,
  ): Promise<PresignedUrlResponse> {
    return this.requestUploadUrl.execute({
      kind: 'import-batch',
      organizationId,
      batchId,
    });
  }

  buildImportBatchMinioPath(
    organizationId: string,
    batchId: string,
    fileId: string,
  ): string {
    return importBatchMinioPath(organizationId, batchId, fileId);
  }

  async generateDownloadUrl(
    userId: string,
    fileId: string,
  ): Promise<DownloadUrlResponse> {
    return this.getDownloadUrl.execute(userId, fileId);
  }

  async generatePresignedGet(objectName: string): Promise<string> {
    return this.store.presignGet(objectName);
  }

  async verifyUpload(
    objectNameOrPath: string,
    policy: UploadPolicy = CV_UPLOAD_POLICY,
  ): Promise<UploadedObject> {
    return this.store.verify(toObjectName(objectNameOrPath), policy);
  }

  async confirmUpload(
    userId: string,
    fileId: string,
    _declaredSize: number,
  ): Promise<FileMetadata> {
    return this.confirmUploadUseCase.execute({
      kind: 'user-cv',
      userId,
      fileId,
      declaredSize: _declaredSize,
    });
  }

  async confirmOrgUpload(params: OrgUploadParams): Promise<FileMetadata> {
    return this.confirmUploadUseCase.execute({ kind: 'org-cv', ...params });
  }

  async deleteObject(objectNameOrPath: string): Promise<void> {
    return this.store.remove(toObjectName(objectNameOrPath));
  }

  async getFileMetadata(userId: string, fileId: string): Promise<FileMetadata> {
    return this.getFileMetadataUseCase.execute(userId, fileId);
  }
}
