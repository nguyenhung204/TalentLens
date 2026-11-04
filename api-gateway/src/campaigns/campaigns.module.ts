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
import { PROPOSAL_QUOTA } from './application/ports';
import { RedisProposalQuota } from './infrastructure/redis-proposal-quota';
import { CreateCampaignUseCase } from './application/create-campaign.use-case';
import { GetCampaignJdUseCase } from './application/get-campaign-jd.use-case';
import { UpdateCampaignJdUseCase } from './application/update-campaign-jd.use-case';
import { ListCampaignsUseCase } from './application/list-campaigns.use-case';
import { GetCampaignUseCase } from './application/get-campaign.use-case';
import { UpdateCampaignUseCase } from './application/update-campaign.use-case';
import { RemoveCampaignUseCase } from './application/remove-campaign.use-case';
import { PublishCampaignUseCase } from './application/publish-campaign.use-case';
import { ListCampaignQuestionsUseCase } from './application/questions/list-campaign-questions.use-case';
import { ReplaceCampaignQuestionsUseCase } from './application/questions/replace-campaign-questions.use-case';
import { RecommendCampaignQuestionsUseCase } from './application/questions/recommend-campaign-questions.use-case';
import { ProposeAiQuestionsUseCase } from './application/questions/propose-ai-questions.use-case';
import { GetAiProposalStatusUseCase } from './application/questions/get-ai-proposal-status.use-case';
import { CreateImportBatchUseCase } from './application/cv-import/create-import-batch.use-case';
import { GetImportBatchUseCase } from './application/cv-import/get-import-batch.use-case';
import { RemoveImportItemUseCase } from './application/cv-import/remove-import-item.use-case';
import { RequestImportUploadUseCase } from './application/cv-import/request-import-upload.use-case';
import { ConfirmImportUploadUseCase } from './application/cv-import/confirm-import-upload.use-case';
import { ListImportItemsUseCase } from './application/cv-import/list-import-items.use-case';
import { UpdateImportDraftUseCase } from './application/cv-import/update-import-draft.use-case';
import { ConfirmImportDraftUseCase } from './application/cv-import/confirm-import-draft.use-case';

const CAMPAIGN_USE_CASES = [
  CreateCampaignUseCase,
  GetCampaignJdUseCase,
  UpdateCampaignJdUseCase,
  ListCampaignsUseCase,
  GetCampaignUseCase,
  UpdateCampaignUseCase,
  RemoveCampaignUseCase,
  PublishCampaignUseCase,
];

const QUESTION_USE_CASES = [
  ListCampaignQuestionsUseCase,
  ReplaceCampaignQuestionsUseCase,
  RecommendCampaignQuestionsUseCase,
  ProposeAiQuestionsUseCase,
  GetAiProposalStatusUseCase,
];

const CV_IMPORT_USE_CASES = [
  CreateImportBatchUseCase,
  GetImportBatchUseCase,
  RemoveImportItemUseCase,
  RequestImportUploadUseCase,
  ConfirmImportUploadUseCase,
  ListImportItemsUseCase,
  UpdateImportDraftUseCase,
  ConfirmImportDraftUseCase,
];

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
    { provide: PROPOSAL_QUOTA, useClass: RedisProposalQuota },
    ...CAMPAIGN_USE_CASES,
    ...QUESTION_USE_CASES,
    ...CV_IMPORT_USE_CASES,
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
