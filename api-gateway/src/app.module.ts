import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { RedisModule } from './common/redis/redis.module';
import { HealthModule } from './health/health.module';
import { AuthModule } from './auth/auth.module';
import { UserModule } from './users/user.module';
import { OutboxModule } from './outbox/outbox.module';
import { FileModule } from './files/file.module';
import { CvModule } from './cv/cv.module';
import { JobDescriptionModule } from './job-descriptions/jd.module';
import { InterviewModule } from './interviews/interview.module';
import { HistoryModule } from './history/history.module';
import { BullMQModule } from './bullmq/bullmq.module';
import { RealtimeGatewayModule } from './realtime/realtime.module';
import { GrpcClientModule } from './grpc-client/grpc-client.module';
import { AnalyticsModule } from './analytics/analytics.module';
import { CvAnalysisModule } from './cv-analysis/cv-analysis.module';
import { KafkaModule } from './kafka';
import { OrganizationsModule } from './organizations/organizations.module';
import { CampaignsModule } from './campaigns/campaigns.module';
import { QuestionBankModule } from './question-bank/question-bank.module';
import { InvitesModule } from './invites/invites.module';
import { ConsentsModule } from './consents/consents.module';
import { MediaModule } from './media/media.module';
import { RetentionModule } from './retention/retention.module';
import { ReportsModule } from './reports/report.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    RedisModule,
    KafkaModule,
    HealthModule,
    AuthModule,
    UserModule,
    OutboxModule,
    FileModule,
    CvModule,
    JobDescriptionModule,
    InterviewModule,
    HistoryModule,
    BullMQModule,
    RealtimeGatewayModule,
    GrpcClientModule,
    AnalyticsModule,
    CvAnalysisModule,
    OrganizationsModule,
    CampaignsModule,
    QuestionBankModule,
    InvitesModule,
    ConsentsModule,
    MediaModule,
    RetentionModule,
    ReportsModule,
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
