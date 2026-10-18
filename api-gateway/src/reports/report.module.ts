import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { GrpcClientModule } from '../grpc-client/grpc-client.module';
import { RolesGuard } from '../auth/roles/roles.guard';
import {
  minioClientProvider,
  minioPresignClientProvider,
} from '../files/minio.provider';
import { ReportController } from './report.controller';
import { ReportAccessService } from './report-access.service';
import { ReportReEvaluationService } from './report-reevaluation.service';
import { ReportService } from './report.service';
import { TranscriptCorrectionService } from './transcript-correction.service';

@Module({
  imports: [ConfigModule, GrpcClientModule],
  controllers: [ReportController],
  providers: [
    minioClientProvider,
    minioPresignClientProvider,
    ReportService,
    ReportAccessService,
    TranscriptCorrectionService,
    ReportReEvaluationService,
    RolesGuard,
  ],
})
export class ReportsModule {}
