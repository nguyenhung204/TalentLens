import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { minioClientProvider } from '../files/minio.provider';
import { pgPoolProvider } from '../interviews/pg.provider';
import { RetentionService } from './retention.service';

@Module({
  imports: [ConfigModule],
  providers: [pgPoolProvider, minioClientProvider, RetentionService],
})
export class RetentionModule {}
