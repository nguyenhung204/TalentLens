import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { FileController } from './file.controller';
import { FileService } from './file.service';
import { pgPoolProvider } from './pg.provider';
import { minioClientProvider } from './minio.provider';

@Module({
  imports: [ConfigModule],
  controllers: [FileController],
  providers: [pgPoolProvider, minioClientProvider, FileService],
  exports: [FileService],
})
export class FileModule {}
