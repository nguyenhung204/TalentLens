import {
  Inject,
  Injectable,
  Logger,
  OnModuleInit,
  OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Kafka, Consumer, EachMessagePayload } from 'kafkajs';
import { SessionCompletionService } from './session-completion.service';
import {
  AnswerSubmissionRepository,
  InterviewQARepository,
  TransactionManager,
  type WorkflowSubmissionStatus,
} from '../database';
import {
  WORKFLOW_REALTIME_NOTIFIER,
  type WorkflowRealtimeNotifier,
} from './session-realtime.notifier';
import {
  isTransientConsumerError,
  KafkaDeadLetterService,
  PermanentConsumerError,
} from '../kafka';

const TOPIC_QUESTION_GENERATED = 'workflow.question_generated';
const TOPIC_EVALUATION_COMPLETED = 'workflow.evaluation_completed';
const TOPIC_STEP_FAILED = 'workflow.step_failed';
const TOPIC_ANSWER_PROCESSED = 'workflow.answer_processed';
const GROUP_ID = 'api-gateway-workflow-events';

/**
 * Accepted turns the workflow did not treat as an answer: an interaction
 * (meta) turn, or a spoken repeat / need-time request (voice-intent fast
 * path). "repeat_after_answer" / "hold_after_answer" carry a partial answer
 * and are promoted as usual.
 */
const NON_ANSWER_ACTIONS = new Set(['meta', 'repeat', 'hold']);

export function isNonAnswerAction(appliedAction?: string): boolean {
  return NON_ANSWER_ACTIONS.has((appliedAction ?? '').trim().toLowerCase());
}

/** BIGINT arrives from pg as a string; null when absent/invalid. */
export function toAnswerStartMs(raw: unknown): number | null {
  if (raw == null || raw === '') return null;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? Math.floor(value) : null;
}

/**
 * Represents a question generated event published by the Workflow Service
 * when a new interview question is produced by the AI Service.
 */
export interface QuestionGeneratedEvent {
  sessionId: string;
  userId: string;
  questionId: string;
  turnId: string;
  questionText: string;
  topic?: string;
  difficultyLevel?: string;
  languagePreference?: string;
}

/**
 * Represents an evaluation completed event published by the Workflow Service
 * when a candidate's answer has been evaluated by the AI Service.
 */
export interface EvaluationCompletedEvent {
  sessionId: string;
  userId: string;
  questionId: string;
  score: number;
  feedback: string;
  strengths?: string[];
  weaknesses?: string[];
}

/**
 * Workflow aborted after activity retries exhausted (AI down, etc.).
 * Must NOT be treated as a successful interview completion.
 */
export interface WorkflowStepFailedEvent {
  workflowId?: string;
  sessionId?: string;
  step?: string;
  phase?: string;
  error?: string;
  languagePreference?: string;
}

export interface AnswerProcessedEvent {
  sessionId: string;
  userId?: string;
  submissionId: string;
  questionId?: string;
  turnId: string;
  status: WorkflowSubmissionStatus;
  appliedAction?: string;
}

/**
 * Kafka consumer that listens for workflow question generation and evaluation
 * events from the Workflow Service. On receipt, forwards the data to the
 * appropriate WebSocket clients via the RealtimeGateway.
 *
 * Event flow:
 *   Workflow Service → Kafka → This Consumer → RealtimeGateway → WebSocket → Client
 */
@Injectable()
export class WorkflowEventsConsumer implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(WorkflowEventsConsumer.name);
  private consumer: Consumer | null = null;
  private isRunning = false;

  constructor(
    @Inject(WORKFLOW_REALTIME_NOTIFIER)
    private readonly realtimeGateway: WorkflowRealtimeNotifier,
    private readonly configService: ConfigService,
    private readonly sessionCompletion: SessionCompletionService,
    private readonly submissions: AnswerSubmissionRepository,
    private readonly qa: InterviewQARepository,
    private readonly tx: TransactionManager,
    private readonly deadLetters: KafkaDeadLetterService,
  ) {}

  async onModuleInit(): Promise<void> {
    await this.start();
  }

  async onModuleDestroy(): Promise<void> {
    await this.stop();
  }

  async start(): Promise<void> {
    if (this.isRunning) return;

    const brokers = (
      this.configService.get<string>('KAFKA_BROKERS') ?? 'kafka:9092'
    ).split(',');

    const kafka = new Kafka({
      clientId: 'api-gateway-workflow-events',
      brokers,
      retry: {
        initialRetryTime: 300,
        retries: 5,
      },
    });

    this.consumer = kafka.consumer({ groupId: GROUP_ID });
    await this.consumer.connect();
    await this.consumer.subscribe({
      topics: [
        TOPIC_QUESTION_GENERATED,
        TOPIC_EVALUATION_COMPLETED,
        TOPIC_STEP_FAILED,
        TOPIC_ANSWER_PROCESSED,
      ],
      fromBeginning: false,
    });

    await this.consumer.run({
      eachMessage: async (payload: EachMessagePayload) => {
        await this.handleMessage(payload);
      },
    });

    this.isRunning = true;
    this.logger.log(
      `Kafka consumer started for topics: ${TOPIC_QUESTION_GENERATED}, ${TOPIC_EVALUATION_COMPLETED}, ${TOPIC_STEP_FAILED}`,
    );
  }

  async stop(): Promise<void> {
    if (this.consumer) {
      await this.consumer.disconnect();
      this.consumer = null;
      this.isRunning = false;
      this.logger.log('Workflow events Kafka consumer stopped');
    }
  }

  private async handleMessage(payload: EachMessagePayload): Promise<void> {
    const { topic, partition, message } = payload;

    if (!message.value) {
      this.logger.warn('Received message with no value, skipping');
      return;
    }

    try {
      const raw = JSON.parse(message.value.toString());
      // Support both DomainEvent envelope format and direct payload
      const eventPayload = raw.payload ?? raw;

      switch (topic) {
        case TOPIC_QUESTION_GENERATED:
          await this.handleQuestionGenerated(
            eventPayload as QuestionGeneratedEvent,
          );
          break;
        case TOPIC_EVALUATION_COMPLETED:
          await this.handleEvaluationCompleted(
            eventPayload as EvaluationCompletedEvent,
          );
          break;
        case TOPIC_STEP_FAILED:
          await this.handleStepFailed(eventPayload as WorkflowStepFailedEvent);
          break;
        case TOPIC_ANSWER_PROCESSED:
          await this.handleAnswerProcessed(
            eventPayload as AnswerProcessedEvent,
          );
          break;
        default:
          this.logger.warn(`Unexpected topic: ${topic}`);
      }
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      if (isTransientConsumerError(error)) {
        this.logger.error(
          `Transient failure on ${topic} partition=${partition} offset=${message.offset}; retrying: ${reason}`,
        );
        throw error;
      }
      // Malformed JSON / invariant violations fail identically on every
      // retry; park them so the partition is not wedged.
      await this.deadLetters.deadLetter({ topic, partition, message, reason });
    }
  }

  private async handleQuestionGenerated(
    event: QuestionGeneratedEvent,
  ): Promise<void> {
    if (
      !event.userId ||
      !event.questionText ||
      !event.questionId ||
      !event.turnId
    ) {
      this.logger.warn(
        'Received question_generated event with missing required fields',
      );
      return;
    }

    this.logger.debug(
      `Forwarding question to client: session=${event.sessionId}, questionId=${event.questionId}, turnId=${event.turnId}, topic=${event.topic ?? 'n/a'}`,
    );

    // Route by language: VI → VieNeu (bilingual code-switching for tech terms),
    // EN → Piper (native English voice).
    const voiceId =
      event.languagePreference === 'vi' || event.languagePreference === 'en'
        ? event.languagePreference
        : 'default';

    // Cache so late joiners (reconnect / joined-gate timeout) get a replay.
    const cacheResult = await this.realtimeGateway.cacheSessionQuestion(
      event.sessionId,
      {
        questionText: event.questionText,
        questionId: event.questionId,
        turnId: event.turnId,
        topic: event.topic,
        voiceId,
      },
    );
    if (cacheResult === 'delivered') {
      this.logger.debug(
        `Ignoring already delivered turn ${event.turnId} for session ${event.sessionId}`,
      );
      return;
    }
    if (cacheResult === 'pending_same') {
      this.logger.debug(
        `Replaying unacknowledged turn ${event.turnId} after Kafka redelivery`,
      );
    }

    // Proctor pause: keep the turn cached but do not push question/TTS to the
    // client (resume will replay). Prevents silent question advance while paused.
    if (this.realtimeGateway.isTtsSuspended(event.sessionId)) {
      this.logger.log(
        `Deferring question ${event.questionId} for paused session ${event.sessionId}`,
      );
      return;
    }

    // Final closing turn: lock mic + play goodbye TTS + handshake teardown.
    if (event.topic === 'closing') {
      const words = event.questionText.split(/\s+/).filter(Boolean).length;
      const estimatedTtsDurationMs = Math.max(2500, words * 420);
      // beginSessionConcluding is idempotent - it will skip duplicate calls
      this.realtimeGateway.beginSessionConcluding(
        event.userId,
        event.sessionId,
        event.questionText,
        estimatedTtsDurationMs + 3000,
        voiceId,
        event.questionId,
      );
      return;
    }

    this.realtimeGateway.sendSessionQuestion(
      event.userId,
      event.questionText,
      event.questionId,
      event.turnId,
      event.topic,
    );
    try {
      this.realtimeGateway.requestTTS(
        event.userId,
        event.sessionId,
        event.questionText,
        voiceId,
        event.questionId,
        event.turnId,
      );
    } catch (error) {
      this.logger.warn(
        `TTS request failed for session ${event.sessionId}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  private async handleEvaluationCompleted(
    event: EvaluationCompletedEvent,
  ): Promise<void> {
    // Deliberately not forwarded: no client listens for `session:evaluation`
    // and per-question scores must not be pushed to the candidate while the
    // interview is running. Final results are served through the report APIs.
    // The topic stays subscribed so the event is consumed and acknowledged.
    this.logger.debug(
      `evaluation_completed received (not forwarded): session=${event.sessionId}, question=${event.questionId}`,
    );
  }

  private async handleAnswerProcessed(
    event: AnswerProcessedEvent,
  ): Promise<void> {
    if (!event.sessionId || !event.submissionId || !event.turnId) {
      this.logger.warn(
        'Received answer_processed event without sessionId/submissionId/turnId',
      );
      return;
    }
    if (
      !['accepted', 'duplicate', 'STALE_TURN', 'failed'].includes(event.status)
    ) {
      this.logger.warn(
        `Received answer_processed event with invalid status ${String(event.status)}`,
      );
      return;
    }
    const row = await this.tx.execute(async (client) => {
      const receipt = await this.submissions.recordWorkflowReceipt(
        {
          sessionId: event.sessionId,
          submissionId: event.submissionId,
          workflowStatus: event.status,
          appliedAction: event.appliedAction,
        },
        client,
      );
      if (!receipt || event.status !== 'accepted' || receipt.qa_id)
        return receipt;
      // "Can you repeat the question?" / "let me think" is not an answer:
      // the workflow did not score it, so it stays out of the transcript.
      if (isNonAnswerAction(event.appliedAction)) return receipt;

      // Temporal's receipt is the only promotion authority. A stale row never
      // reaches interview_qa, and a mismatched receipt aborts atomically.
      if (receipt.turn_id !== event.turnId) {
        throw new PermanentConsumerError(
          `answer_processed turn mismatch for submission ${event.submissionId}`,
        );
      }
      const qa = await this.qa.upsertAnswer(
        {
          sessionId: receipt.session_id,
          questionIndex: receipt.question_index,
          questionText: receipt.question_text,
          answerText: receipt.answer_text,
          answerAudioPath: receipt.answer_audio_path,
          answerStartMs: toAnswerStartMs(receipt.answer_start_ms),
        },
        client,
      );
      await this.submissions.attachQAForSession(
        client,
        receipt.session_id,
        receipt.submission_id,
        qa.id,
      );
      return { ...receipt, qa_id: qa.id };
    });
    if (!row) {
      // Terminal receipt replays are harmless; missing rows can occur during
      // a rolling deployment before the Gateway starts writing durable rows.
      this.logger.debug(
        `Ignoring unmatched/terminal answer_processed receipt session=${event.sessionId} submission=${event.submissionId}`,
      );
      return;
    }
    this.realtimeGateway.sendTurnProcessed(row.user_id, {
      sessionId: row.session_id,
      submissionId: row.submission_id,
      turnId: row.turn_id,
      status: event.status,
      appliedAction: event.appliedAction,
    });
  }

  private resolveSessionId(event: WorkflowStepFailedEvent): string | null {
    if (event.sessionId) {
      return event.sessionId;
    }
    // Legacy events / fallback: workflowId is "interview-{sessionId}".
    const wf = event.workflowId ?? '';
    const match = /^interview-(.+)$/.exec(wf);
    return match?.[1] ?? null;
  }

  private async handleStepFailed(
    event: WorkflowStepFailedEvent,
  ): Promise<void> {
    const sessionId = this.resolveSessionId(event);
    if (!sessionId) {
      this.logger.warn(
        'Received workflow.step_failed without sessionId/workflowId; skipping',
      );
      return;
    }

    this.logger.error(
      `Workflow step failed for session ${sessionId}: step=${event.step ?? '?'}, phase=${event.phase ?? '?'}, error=${event.error ?? '?'}`,
    );

    const result = await this.sessionCompletion.markSystemFailed(sessionId, {
      step: event.step,
      phase: event.phase,
      error: event.error,
    });
    if (!result) {
      this.logger.warn(
        `Cannot notify system failure for unknown session ${sessionId}`,
      );
      return;
    }

    this.realtimeGateway.sendSessionTerminated(result.userId, {
      sessionId,
      reason: 'system',
    });
  }
}
