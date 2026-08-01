import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { RolesGuard } from '../auth/roles/roles.guard';
import { FileModule } from '../files/file.module';
import { JobDescriptionModule } from '../job-descriptions/jd.module';
import { OutboxModule } from '../outbox/outbox.module';
import { pgPoolProvider } from '../interviews/pg.provider';
import { CampaignsController } from './campaigns.controller';
import { CampaignsService } from './campaigns.service';
import { CampaignQuestionsService } from './campaign-questions.service';
import { CampaignCandidatesService } from './campaign-candidates.service';
import { CvImportService } from './cv-import.service';

@Module({
  imports: [ConfigModule, FileModule, OutboxModule, JobDescriptionModule],
  controllers: [CampaignsController],
  providers: [
    pgPoolProvider,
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
