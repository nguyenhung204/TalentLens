import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { GrpcClientModule } from '../grpc-client/grpc-client.module';
import { RolesGuard } from '../auth/roles/roles.guard';
import { ReportController } from './report.controller';
import { ReportAccessService } from './report-access.service';
import { ReportDecisionService } from './report-decision.service';
import { ReportReEvaluationService } from './report-reevaluation.service';
import { ReportService } from './report.service';
import { ReportTranslationService } from './report-translation.service';
import { TranscriptCorrectionService } from './transcript-correction.service';

@Module({
  imports: [ConfigModule, GrpcClientModule],
  controllers: [ReportController],
  providers: [
    ReportService,
    ReportAccessService,
    TranscriptCorrectionService,
    ReportDecisionService,
    ReportReEvaluationService,
    ReportTranslationService,
    RolesGuard,
  ],
})
export class ReportsModule {}
