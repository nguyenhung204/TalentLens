import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { InterviewController } from './interview.controller';
import { CreateSessionUseCase } from './application/create-session.use-case';
import { SubmitAnswerUseCase } from './application/submit-answer.use-case';
import { GetAnswerSubmissionUseCase } from './application/get-answer-submission.use-case';
import { GetInterviewCheckpointUseCase } from './application/get-interview-checkpoint.use-case';
import { StartInterviewUseCase } from './application/start-interview.use-case';
import { EndSessionUseCase } from './application/end-session.use-case';
import { MarkAwaitingMediaUseCase } from './application/mark-awaiting-media.use-case';
import { WORKFLOW_ENGINE } from './application/ports/workflow-engine.port';
import { GrpcWorkflowEngine } from './infrastructure/grpc-workflow-engine.adapter';
import { SessionCompletionService } from './session-completion.service';
import { InterviewProctoringService } from './interview-proctoring.service';
import { SessionCompletedConsumer } from './session-completed.consumer';
import { HandleWorkflowEventUseCase } from './application/handle-workflow-event.use-case';
import { QuestionGeneratedHandler } from './application/workflow-events/question-generated.handler';
import { AnswerProcessedHandler } from './application/workflow-events/answer-processed.handler';
import { StepFailedHandler } from './application/workflow-events/step-failed.handler';
import { HandleAudioAssembledUseCase } from './application/handle-audio-assembled.use-case';
import { OFFLINE_READY_PUBLISHER } from './application/ports/offline-ready-publisher.port';
import { KafkaOfflineReadyPublisher } from './infrastructure/kafka-offline-ready.publisher';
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
    { provide: WORKFLOW_ENGINE, useClass: GrpcWorkflowEngine },
    CreateSessionUseCase,
    SubmitAnswerUseCase,
    GetAnswerSubmissionUseCase,
    GetInterviewCheckpointUseCase,
    StartInterviewUseCase,
    EndSessionUseCase,
    MarkAwaitingMediaUseCase,
    InterviewProctoringService,
    SessionCompletedConsumer,
    { provide: OFFLINE_READY_PUBLISHER, useClass: KafkaOfflineReadyPublisher },
    HandleAudioAssembledUseCase,
    AudioAssembledConsumer,
    QuestionGeneratedHandler,
    AnswerProcessedHandler,
    StepFailedHandler,
    HandleWorkflowEventUseCase,
    WorkflowEventsConsumer,
    WorkflowStartReconciliationService,
    AnswerSubmissionRelayWorker,
    AbandonedSessionReaperService,
    IdleSessionWatchdogService,
  ],
  exports: [
    GetInterviewCheckpointUseCase,
    SessionCompletionService,
    InterviewProctoringService,
  ],
})
export class InterviewModule {}
