import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { minioClientProvider } from '../files/minio.provider';
import { RetentionService } from './retention.service';

@Module({
  imports: [ConfigModule],
  providers: [minioClientProvider, RetentionService],
})
export class RetentionModule {}
