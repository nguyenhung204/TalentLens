import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { RolesGuard } from '../auth/roles/roles.guard';
import { FileModule } from '../files/file.module';
import { GrpcClientModule } from '../grpc-client';
import { JobDescriptionModule } from '../job-descriptions/jd.module';
import { OutboxModule } from '../outbox/outbox.module';
import { HrEventsModule } from '../realtime/hr-events.module';
import { CampaignsController } from './campaigns.controller';
import { CampaignsService } from './campaigns.service';
import { CampaignQuestionsService } from './campaign-questions.service';
import { CampaignCandidatesService } from './campaign-candidates.service';
import { CvImportService } from './cv-import.service';

@Module({
  imports: [
    ConfigModule,
    FileModule,
    GrpcClientModule,
    OutboxModule,
    JobDescriptionModule,
    HrEventsModule,
  ],
  controllers: [CampaignsController],
  providers: [
    CampaignsService,
    CampaignQuestionsService,
    CampaignCandidatesService,
    CvImportService,
    RolesGuard,
  ],
  exports: [
    CampaignsService,
    CampaignQuestionsService,
    CampaignCandidatesService,
    CvImportService,
  ],
})
export class CampaignsModule {}
