import {
  Injectable,
  Logger,
  OnModuleInit,
  OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Kafka, Consumer, EachMessagePayload } from 'kafkajs';
import { RealtimeGateway } from '../realtime';

const TOPIC_QUESTION_GENERATED = 'workflow.question_generated';
const TOPIC_EVALUATION_COMPLETED = 'workflow.evaluation_completed';
const GROUP_ID = 'api-gateway-workflow-events';

/**
 * Represents a question generated event published by the Workflow Service
 * when a new interview question is produced by the AI Service.
 */
export interface QuestionGeneratedEvent {
  sessionId: string;
  userId: string;
  questionId: string;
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
    private readonly realtimeGateway: RealtimeGateway,
    private readonly configService: ConfigService,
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
      topics: [TOPIC_QUESTION_GENERATED, TOPIC_EVALUATION_COMPLETED],
      fromBeginning: false,
    });

    await this.consumer.run({
      eachMessage: async (payload: EachMessagePayload) => {
        await this.handleMessage(payload);
      },
    });

    this.isRunning = true;
    this.logger.log(
      `Kafka consumer started for topics: ${TOPIC_QUESTION_GENERATED}, ${TOPIC_EVALUATION_COMPLETED}`,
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
    const { topic, message } = payload;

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
          await this.handleQuestionGenerated(eventPayload as QuestionGeneratedEvent);
          break;
        case TOPIC_EVALUATION_COMPLETED:
          await this.handleEvaluationCompleted(eventPayload as EvaluationCompletedEvent);
          break;
        default:
          this.logger.warn(`Unexpected topic: ${topic}`);
      }
    } catch (error) {
      this.logger.error(
        `Failed to process workflow event from topic ${topic}: ${error instanceof Error ? error.message : String(error)}`,
      );
      // Let kafkajs retry based on its configured retry policy
      throw error;
    }
  }

  private async handleQuestionGenerated(
    event: QuestionGeneratedEvent,
  ): Promise<void> {
    if (!event.userId || !event.questionText || !event.questionId) {
      this.logger.warn(
        'Received question_generated event with missing required fields',
      );
      return;
    }

    this.logger.debug(
      `Forwarding question to client: session=${event.sessionId}, questionId=${event.questionId}, topic=${event.topic ?? 'n/a'}`,
    );

    // Voice for Piper TTS, selected by language.
    const voiceId =
      event.languagePreference === 'vi' || event.languagePreference === 'en'
        ? event.languagePreference
        : 'default';

    // Cache so late joiners (reconnect / joined-gate timeout) get a replay.
    this.realtimeGateway.cacheSessionQuestion(event.sessionId, {
      questionText: event.questionText,
      questionId: event.questionId,
      topic: event.topic,
      voiceId,
    });

    // Final closing turn: lock mic + play goodbye TTS + handshake teardown.
    if (event.topic === 'closing') {
      const words = event.questionText.split(/\s+/).filter(Boolean).length;
      const estimatedTtsDurationMs = Math.max(2500, words * 420);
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
      event.topic,
    );
    try {
      this.realtimeGateway.requestTTS(
        event.userId,
        event.sessionId,
        event.questionText,
        voiceId,
        event.questionId,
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
    if (!event.userId || event.score === undefined || !event.feedback) {
      this.logger.warn(
        'Received evaluation_completed event with missing required fields',
      );
      return;
    }

    this.logger.debug(
      `Forwarding evaluation to client: session=${event.sessionId}, score=${event.score}`,
    );

    this.realtimeGateway.sendSessionEvaluation(
      event.userId,
      event.score,
      event.feedback,
    );
  }
}
