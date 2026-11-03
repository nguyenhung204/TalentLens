import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ConfirmUploadUseCase } from './application/confirm-upload.use-case';
import { GetDownloadUrlUseCase } from './application/get-download-url.use-case';
import { GetFileMetadataUseCase } from './application/get-file-metadata.use-case';
import { OBJECT_STORE } from './application/ports';
import { RequestUploadUrlUseCase } from './application/request-upload-url.use-case';
import { FileController } from './file.controller';
import { FileService } from './file.service';
import { MinioObjectStore } from './infrastructure/minio-object-store';
import {
  minioClientProvider,
  minioPresignClientProvider,
} from './minio.provider';

@Module({
  imports: [ConfigModule],
  controllers: [FileController],
  providers: [
    minioClientProvider,
    minioPresignClientProvider,
    MinioObjectStore,
    { provide: OBJECT_STORE, useExisting: MinioObjectStore },
    RequestUploadUrlUseCase,
    ConfirmUploadUseCase,
    GetDownloadUrlUseCase,
    GetFileMetadataUseCase,
    FileService,
  ],
  exports: [FileService],
})
export class FileModule {}
