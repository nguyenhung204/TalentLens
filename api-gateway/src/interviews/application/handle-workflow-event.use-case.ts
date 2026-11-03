import { Injectable, Logger } from '@nestjs/common';
import {
  TOPIC_ANSWER_PROCESSED,
  TOPIC_EVALUATION_COMPLETED,
  TOPIC_QUESTION_GENERATED,
  TOPIC_STEP_FAILED,
  type AnswerProcessedEvent,
  type EvaluationCompletedEvent,
  type QuestionGeneratedEvent,
  type WorkflowStepFailedEvent,
} from '../domain/workflow-events';
import { AnswerProcessedHandler } from './workflow-events/answer-processed.handler';
import { QuestionGeneratedHandler } from './workflow-events/question-generated.handler';
import { StepFailedHandler } from './workflow-events/step-failed.handler';

/**
 * Applies one decoded Workflow Service event: routes it by topic to the
 * handler that owns the side effects. Transport concerns (decode, offset
 * handling, dead-lettering) stay in the Kafka consumer.
 */
@Injectable()
export class HandleWorkflowEventUseCase {
  private readonly logger = new Logger(HandleWorkflowEventUseCase.name);

  constructor(
    private readonly questionGenerated: QuestionGeneratedHandler,
    private readonly answerProcessed: AnswerProcessedHandler,
    private readonly stepFailed: StepFailedHandler,
  ) {}

  async execute(topic: string, payload: unknown): Promise<void> {
    switch (topic) {
      case TOPIC_QUESTION_GENERATED:
        await this.questionGenerated.handle(payload as QuestionGeneratedEvent);
        break;
      case TOPIC_EVALUATION_COMPLETED:
        this.handleEvaluationCompleted(payload as EvaluationCompletedEvent);
        break;
      case TOPIC_STEP_FAILED:
        await this.stepFailed.handle(payload as WorkflowStepFailedEvent);
        break;
      case TOPIC_ANSWER_PROCESSED:
        await this.answerProcessed.handle(payload as AnswerProcessedEvent);
        break;
      default:
        this.logger.warn(`Unexpected topic: ${topic}`);
    }
  }

  private handleEvaluationCompleted(event: EvaluationCompletedEvent): void {
    // Deliberately not forwarded: no client listens for `session:evaluation`
    // and per-question scores must not be pushed to the candidate while the
    // interview is running. Final results are served through the report APIs.
    // The topic stays subscribed so the event is consumed and acknowledged.
    this.logger.debug(
      `evaluation_completed received (not forwarded): session=${event.sessionId}, question=${event.questionId}`,
    );
  }
}
