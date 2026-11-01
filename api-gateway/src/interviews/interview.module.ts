import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { InterviewController } from './interview.controller';
import { InterviewService } from './interview.service';
import { SessionCompletionService } from './session-completion.service';
import { InterviewProctoringService } from './interview-proctoring.service';
import { SessionCompletedConsumer } from './session-completed.consumer';
import { AudioAssembledConsumer } from './audio-assembled.consumer';
import { WorkflowEventsConsumer } from './workflow-events.consumer';
import { WorkflowStartReconciliationService } from './workflow-start-reconciliation.service';
import { AnswerSubmissionRelayWorker } from './answer-submission-relay.worker';
import { AbandonedSessionReaperService } from './abandoned-session-reaper.service';
import { IdleSessionWatchdogService } from './idle-session-watchdog.service';
import { OutboxModule } from '../outbox';
import { GrpcClientModule } from '../grpc-client';
import { RealtimeGatewayModule } from '../realtime';
import { InterviewReadModule } from './interview-read.module';

@Module({
  imports: [
    ConfigModule,
    OutboxModule,
    GrpcClientModule,
    InterviewReadModule,
    RealtimeGatewayModule,
  ],
  controllers: [InterviewController],
  providers: [
    SessionCompletionService,
    InterviewService,
    InterviewProctoringService,
    SessionCompletedConsumer,
    AudioAssembledConsumer,
    WorkflowEventsConsumer,
    WorkflowStartReconciliationService,
    AnswerSubmissionRelayWorker,
    AbandonedSessionReaperService,
    IdleSessionWatchdogService,
  ],
  exports: [
    InterviewService,
    SessionCompletionService,
    InterviewProctoringService,
  ],
})
export class InterviewModule {}
