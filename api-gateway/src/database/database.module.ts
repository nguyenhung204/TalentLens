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
import { JobDescriptionRepository } from './repositories/job-description.repository';
import { InterviewMediaRepository } from './repositories/interview-media.repository';
import { InterviewLifecycleRepository } from './repositories/interview-lifecycle.repository';
import { AnswerSubmissionRepository } from './repositories/answer-submission.repository';
import { MailRepository } from './repositories/mail.repository';
import { MailAuthoringRepository } from './repositories/mail-authoring.repository';

const REPOSITORIES = [
  SessionRepository,
  MailRepository,
  MailAuthoringRepository,
  InterviewQARepository,
  CampaignRepository,
  CandidateRepository,
  CvRepository,
  UserRepository,
  JobDescriptionRepository,
  InterviewMediaRepository,
  InterviewLifecycleRepository,
  AnswerSubmissionRepository,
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
