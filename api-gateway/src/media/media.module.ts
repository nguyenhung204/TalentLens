import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { RolesGuard } from '../auth/roles/roles.guard';
import {
  minioClientProvider,
  minioPresignClientProvider,
} from '../files/minio.provider';
import { pgPoolProvider } from '../interviews/pg.provider';
import { MediaController } from './media.controller';
import { MediaService } from './media.service';

@Module({
  imports: [ConfigModule],
  controllers: [MediaController],
  providers: [
    pgPoolProvider,
    minioClientProvider,
    minioPresignClientProvider,
    MediaService,
    RolesGuard,
  ],
  exports: [MediaService],
})
export class MediaModule {}
