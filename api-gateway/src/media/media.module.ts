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
import { OutboxModule } from '../outbox/outbox.module';

@Module({
  imports: [ConfigModule, OutboxModule],
  controllers: [MediaController],
  providers: [
    minioClientProvider,
    minioPresignClientProvider,
    MediaService,
    MediaUploadService,
    MediaSessionAccess,
    ProctoringEventsService,
    RolesGuard,
  ],
  exports: [MediaService],
})
export class MediaModule {}
