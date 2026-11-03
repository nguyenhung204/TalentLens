import { Test } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import {
  AnswerSubmissionRepository,
  InterviewQARepository,
  TransactionManager,
} from '../database';
import { IdempotentConsumerService, KafkaDeadLetterService } from '../kafka';
import { AudioAssembledConsumer } from './audio-assembled.consumer';
import { WorkflowEventsConsumer } from './workflow-events.consumer';
import { HandleAudioAssembledUseCase } from './application/handle-audio-assembled.use-case';
import { HandleWorkflowEventUseCase } from './application/handle-workflow-event.use-case';
import { QuestionGeneratedHandler } from './application/workflow-events/question-generated.handler';
import { AnswerProcessedHandler } from './application/workflow-events/answer-processed.handler';
import { StepFailedHandler } from './application/workflow-events/step-failed.handler';
import { OFFLINE_READY_PUBLISHER } from './application/ports/offline-ready-publisher.port';
import { SessionCompletionService } from './session-completion.service';
import { WORKFLOW_REALTIME_NOTIFIER } from './session-realtime.notifier';

describe('interview consumers dependency wiring', () => {
  it('resolves each consumer exactly once with its use case and ports', async () => {
    const offlineReady = { publish: jest.fn() };
    const moduleRef = await Test.createTestingModule({
      providers: [
        AudioAssembledConsumer,
        WorkflowEventsConsumer,
        HandleAudioAssembledUseCase,
        HandleWorkflowEventUseCase,
        QuestionGeneratedHandler,
        AnswerProcessedHandler,
        StepFailedHandler,
        { provide: OFFLINE_READY_PUBLISHER, useValue: offlineReady },
        { provide: ConfigService, useValue: { get: jest.fn() } },
        { provide: InterviewQARepository, useValue: {} },
        { provide: AnswerSubmissionRepository, useValue: {} },
        { provide: TransactionManager, useValue: {} },
        { provide: IdempotentConsumerService, useValue: {} },
        { provide: KafkaDeadLetterService, useValue: {} },
        { provide: SessionCompletionService, useValue: {} },
        { provide: WORKFLOW_REALTIME_NOTIFIER, useValue: {} },
      ],
    }).compile();

    expect(moduleRef.get(AudioAssembledConsumer)).toBeInstanceOf(
      AudioAssembledConsumer,
    );
    expect(moduleRef.get(WorkflowEventsConsumer)).toBeInstanceOf(
      WorkflowEventsConsumer,
    );
    const useCase = moduleRef.get(HandleAudioAssembledUseCase) as any;
    expect(useCase.offlineReady).toBe(offlineReady);
    expect(useCase.submissions).toBeDefined();
  });
});
