import { Global, Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { DatabaseService } from './database.service';
import { TransactionManager } from './transaction.manager';
import { SessionRepository } from './repositories/session.repository';
import { InterviewQARepository } from './repositories/interview-qa.repository';
import { CampaignRepository } from './repositories/campaign.repository';
import { CandidateRepository } from './repositories/candidate.repository';
import { CvRepository } from './repositories/cv.repository';
import { UserRepository } from './repositories/user.repository';
import { GoogleIdentityRepository } from './repositories/google-identity.repository';
import { JobDescriptionRepository } from './repositories/job-description.repository';
import { InterviewMediaRepository } from './repositories/interview-media.repository';
import { InterviewLifecycleRepository } from './repositories/interview-lifecycle.repository';
import { AnswerSubmissionRepository } from './repositories/answer-submission.repository';
import { MailRepository } from './repositories/mail.repository';
import { MailAuthoringRepository } from './repositories/mail-authoring.repository';
import { AuditLogRepository } from './repositories/audit-log.repository';
import { ReportQueryRepository } from './repositories/report-query.repository';
import { HrDecisionRepository } from './repositories/hr-decision.repository';
import { EvaluationRunRepository } from './repositories/evaluation-run.repository';
import { EvaluationResultRepository } from './repositories/evaluation-result.repository';
import { TranscriptCorrectionRepository } from './repositories/transcript-correction.repository';
import { CvImportRepository } from './repositories/cv-import.repository';
import { CampaignQuestionRepository } from './repositories/campaign-question.repository';
import { ConsentRepository } from './repositories/consent.repository';
import { OrganizationRepository } from './repositories/organization.repository';
import { QuestionBankRepository } from './repositories/question-bank.repository';
import { InviteRepository } from './repositories/invite.repository';
import { MediaUploadRepository } from './repositories/media-upload.repository';
import { MediaReviewRepository } from './repositories/media-review.repository';
import { ProctoringEventRepository } from './repositories/proctoring-event.repository';
import { AppSettingRepository } from './repositories/app-setting.repository';
import { RetentionRepository } from './repositories/retention.repository';
import { OutboxEventRepository } from './repositories/outbox-event.repository';
import { DeadLetterRepository } from './repositories/dead-letter.repository';
import { ProcessedEventRepository } from './repositories/processed-event.repository';
import { SessionOpsRepository } from './repositories/session-ops.repository';
import { OpsStatusRepository } from './repositories/ops-status.repository';
import { LiveSessionRepository } from './repositories/live-session.repository';
import { AbandonedSessionRepository } from './repositories/abandoned-session.repository';
import { MailDeliveryRepository } from './repositories/mail-delivery.repository';
import { MailOutboxRepository } from './repositories/mail-outbox.repository';
import { RateLimitConfigRepository } from './repositories/rate-limit-config.repository';
import { HrEventAccessRepository } from './repositories/hr-event-access.repository';
import { HrCandidateQueryRepository } from './repositories/hr-candidate-query.repository';
import { HrReportQueryRepository } from './repositories/hr-report-query.repository';
import { HrMailQueryRepository } from './repositories/hr-mail-query.repository';
import { HrStatsRepository } from './repositories/hr-stats.repository';
import { BulkAudienceRepository } from './repositories/bulk-audience.repository';
import { OpsTrendRepository } from './repositories/ops-trend.repository';
import { OpsTrendEventsRepository } from './repositories/ops-trend-events.repository';
import { AdminUserRepository } from './repositories/admin-user.repository';
import { AdminOrganizationRepository } from './repositories/admin-organization.repository';

const REPOSITORIES = [
  SessionRepository,
  MailRepository,
  MailAuthoringRepository,
  InterviewQARepository,
  CampaignRepository,
  CandidateRepository,
  CvRepository,
  UserRepository,
  GoogleIdentityRepository,
  JobDescriptionRepository,
  InterviewMediaRepository,
  InterviewLifecycleRepository,
  AnswerSubmissionRepository,
  AuditLogRepository,
  ReportQueryRepository,
  HrDecisionRepository,
  EvaluationRunRepository,
  EvaluationResultRepository,
  TranscriptCorrectionRepository,
  CvImportRepository,
  CampaignQuestionRepository,
  ConsentRepository,
  OrganizationRepository,
  QuestionBankRepository,
  InviteRepository,
  MediaUploadRepository,
  MediaReviewRepository,
  ProctoringEventRepository,
  AppSettingRepository,
  RetentionRepository,
  OutboxEventRepository,
  DeadLetterRepository,
  ProcessedEventRepository,
  SessionOpsRepository,
  OpsStatusRepository,
  LiveSessionRepository,
  AbandonedSessionRepository,
  MailDeliveryRepository,
  MailOutboxRepository,
  RateLimitConfigRepository,
  HrEventAccessRepository,
  HrCandidateQueryRepository,
  HrReportQueryRepository,
  HrMailQueryRepository,
  HrStatsRepository,
  BulkAudienceRepository,
  OpsTrendRepository,
  OpsTrendEventsRepository,
  AdminUserRepository,
  AdminOrganizationRepository,
];

/**
 * DatabaseModule — @Global singleton pool + repositories available to every module.
 *
 * Import once in AppModule. Because it is @Global, every module in the
 * application can inject DatabaseService, TransactionManager, and any
 * repository without adding DatabaseModule to their own imports array.
 */
@Global()
@Module({
  imports: [ConfigModule],
  providers: [DatabaseService, TransactionManager, ...REPOSITORIES],
  exports: [DatabaseService, TransactionManager, ...REPOSITORIES],
})
export class DatabaseModule {}
