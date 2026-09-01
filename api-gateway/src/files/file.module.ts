import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { FileController } from './file.controller';
import { FileService } from './file.service';
import {
  minioClientProvider,
  minioPresignClientProvider,
} from './minio.provider';

@Module({
  imports: [ConfigModule],
  controllers: [FileController],
  providers: [minioClientProvider, minioPresignClientProvider, FileService],
  exports: [FileService],
})
export class FileModule {}
