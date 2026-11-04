import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { RolesGuard } from '../auth/roles/roles.guard';
import {
  minioClientProvider,
  minioPresignClientProvider,
} from '../files/minio.provider';
import { MediaController } from './media.controller';
import { MediaService } from './media.service';
import { MediaUploadService } from './media-upload.service';
import { MediaSessionAccess } from './media-session-access.service';
import { ProctoringEventsService } from './proctoring-events.service';
import { FinalizeManifestUseCase } from './application/finalize-manifest.use-case';
import { VerifyMediaChunkUseCase } from './application/verify-media-chunk.use-case';
import { GetSessionCaptureUseCase } from './application/get-session-capture.use-case';
import { IngestProctoringEventsUseCase } from './application/ingest-proctoring-events.use-case';
import { ListProctoringEventsForReviewUseCase } from './application/list-proctoring-events-for-review.use-case';
import { OutboxModule } from '../outbox/outbox.module';

@Module({
  imports: [ConfigModule, OutboxModule],
  controllers: [MediaController],
  providers: [
    minioClientProvider,
    minioPresignClientProvider,
    MediaService,
    VerifyMediaChunkUseCase,
    FinalizeManifestUseCase,
    MediaUploadService,
    MediaSessionAccess,
    IngestProctoringEventsUseCase,
    ListProctoringEventsForReviewUseCase,
    GetSessionCaptureUseCase,
    ProctoringEventsService,
    RolesGuard,
  ],
  exports: [MediaService],
})
export class MediaModule {}
