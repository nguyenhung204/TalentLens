export { FileModule } from './file.module';
export { FileService } from './file.service';
export { MINIO_CLIENT } from './minio.provider';
export {
  CV_UPLOAD_POLICY,
  MAX_CV_UPLOAD_BYTES,
  verifyUploadedObject,
} from './uploaded-object';
export type { UploadPolicy, UploadedObject } from './uploaded-object';
export type {
  FileMetadata,
  PresignedUrlResponse,
  DownloadUrlResponse,
} from './interfaces';
export { ConfirmUploadDto } from './dto';
