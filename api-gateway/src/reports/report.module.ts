import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { RolesGuard } from '../auth/roles/roles.guard';
import {
  minioClientProvider,
  minioPresignClientProvider,
} from '../files/minio.provider';
import { ReportController } from './report.controller';
import { ReportAccessService } from './report-access.service';
import { ReportReEvaluationService } from './report-reevaluation.service';
import { ReportService } from './report.service';
import { SessionEvaluationClient } from './session-evaluation.client';
import { TranscriptCorrectionService } from './transcript-correction.service';

@Module({
  imports: [ConfigModule],
  controllers: [ReportController],
  providers: [
    minioClientProvider,
    minioPresignClientProvider,
    ReportService,
    ReportAccessService,
    TranscriptCorrectionService,
    ReportReEvaluationService,
    SessionEvaluationClient,
    RolesGuard,
  ],
})
export class ReportsModule {}
