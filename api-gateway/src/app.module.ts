import { Module } from '@nestjs/common';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import {
  CoreModule,
  InterviewDomainModule,
  CampaignDomainModule,
  DocumentDomainModule,
  AdminModule,
} from './domains';

/**
 * AppModule — root composition of the API Gateway.
 *
 * Domain structure:
 *   CoreModule             → Config, Database, Redis, Kafka, Auth, Users, Health, Outbox
 *   DocumentDomainModule   → Files, CV, CV-Analysis, Job Descriptions
 *   InterviewDomainModule  → Interview, History, Realtime, Media, Consents, gRPC, BullMQ
 *   CampaignDomainModule   → Campaigns, Question Bank, Invites, Organizations
 *   AdminModule            → Analytics, Reports, Retention, Settings
 */
@Module({
  imports: [
    // Foundation — must be first (provides @Global DatabaseModule, Redis, Auth)
    CoreModule,

    // Domain slices — order independent (all depend only on Core)
    DocumentDomainModule,
    InterviewDomainModule,
    CampaignDomainModule,

    // Administration
    AdminModule,
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
