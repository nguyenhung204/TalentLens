import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { RolesGuard } from '../auth/roles/roles.guard';
import {
  minioClientProvider,
  minioPresignClientProvider,
} from '../files/minio.provider';
import { pgPoolProvider } from '../interviews/pg.provider';
import { ReportController } from './report.controller';
import { ReportService } from './report.service';

@Module({
  imports: [ConfigModule],
  controllers: [ReportController],
  providers: [
    pgPoolProvider,
    minioClientProvider,
    minioPresignClientProvider,
    ReportService,
    RolesGuard,
  ],
})
export class ReportsModule {}
