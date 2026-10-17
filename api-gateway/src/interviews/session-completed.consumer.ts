import {
  Injectable,
  Logger,
  OnModuleInit,
  OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Kafka, Consumer, EachMessagePayload } from 'kafkajs';
import { SessionCompletionService } from './session-completion.service';
import { SessionCompletedEvent } from './interfaces';
import {
  IdempotentConsumerService,
  isTransientConsumerError,
  KafkaDeadLetterService,
} from '../kafka';

const TOPIC = 'session.completed';
const GROUP_ID = 'api-gateway-session-completed';

/**
 * Kafka consumer that listens for session.completed events
 * published by the Workflow Service. On receipt, persists the
 * transcript, scores, and feedback to PostgreSQL.
 * Implements idempotent processing via event_id deduplication.
 */
@Injectable()
export class SessionCompletedConsumer implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(SessionCompletedConsumer.name);
  private consumer: Consumer | null = null;
  private isRunning = false;

  constructor(
    private readonly sessionCompletionService: SessionCompletionService,
    private readonly configService: ConfigService,
    private readonly idempotentService: IdempotentConsumerService,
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
      clientId: 'api-gateway-interviews',
      brokers,
      retry: {
        initialRetryTime: 300,
        retries: 5,
      },
    });

    this.consumer = kafka.consumer({ groupId: GROUP_ID });
    await this.consumer.connect();
    await this.consumer.subscribe({ topic: TOPIC, fromBeginning: false });

    await this.consumer.run({
      eachMessage: async (payload: EachMessagePayload) => {
        await this.handleMessage(payload);
      },
    });

    this.isRunning = true;
    this.logger.log(`Kafka consumer started for topic: ${TOPIC}`);
  }

  async stop(): Promise<void> {
    if (this.consumer) {
      await this.consumer.disconnect();
      this.consumer = null;
      this.isRunning = false;
      this.logger.log('Kafka consumer stopped');
    }
  }

  private async handleMessage(payload: EachMessagePayload): Promise<void> {
    const { message } = payload;

    if (!message.value) {
      this.logger.warn('Received message with no value, skipping');
      return;
    }

    // Stays empty until the payload decodes: an undecodable message must not
    // mark its Kafka key (often the sessionId) as processed.
    let eventId = '';
    try {
      const raw = JSON.parse(message.value.toString()) as SessionCompletedRaw;
      // Support DomainEvent envelope ({ payload: {...} }) and flat payloads.
      const body = raw.payload ?? raw;
      eventId =
        (typeof raw.event_id === 'string' && raw.event_id) ||
        (typeof body.event_id === 'string' && body.event_id) ||
        message.key?.toString() ||
        '';

      // Idempotent processing: workflow-service may re-emit session.completed
      // (activity retry) with the same deterministic event id.
      if (
        eventId &&
        (await this.idempotentService.isAlreadyProcessed(eventId))
      ) {
        this.logger.debug(
          `Skipping duplicate session.completed event: ${eventId}`,
        );
        return;
      }

      const event = toSessionCompletedEvent(body);
      if (!event.sessionId) {
        await this.deadLetter(payload, 'missing sessionId', eventId);
        return;
      }

      this.logger.debug(
        `Processing session.completed event for session: ${event.sessionId}`,
      );

      await this.sessionCompletionService.handleSessionCompleted(event);

      // Mark as processed after successful handling
      if (eventId) {
        await this.idempotentService.markAsProcessed(eventId, TOPIC);
      }

      this.logger.debug(
        `Successfully processed session.completed for session: ${event.sessionId}`,
      );
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      if (isTransientConsumerError(error)) {
        this.logger.error(
          `Transient failure on session.completed offset=${message.offset} eventId=${eventId || '-'}; retrying: ${reason}`,
        );
        throw error;
      }
      // Decode/validation/business errors fail identically on every retry:
      // park the message so the partition keeps moving.
      await this.deadLetter(payload, reason, eventId);
    }
  }

  private async deadLetter(
    { topic, partition, message }: EachMessagePayload,
    reason: string,
    eventId: string,
  ): Promise<void> {
    await this.deadLetters.deadLetter({
      topic,
      partition,
      message,
      reason,
      eventId,
    });
    if (eventId) await this.idempotentService.markAsProcessed(eventId, TOPIC);
  }
}

type SessionCompletedRaw = Record<string, unknown> & {
  event_id?: unknown;
  payload?: Record<string, unknown>;
};

/** Scalar payload field as text; objects/arrays are not valid text fields. */
function asText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean')
    return String(value);
  return '';
}

/** Map snake_case / camelCase producer payloads onto the domain event. */
function toSessionCompletedEvent(
  body: Record<string, unknown>,
): SessionCompletedEvent {
  const summary =
    body.summary && typeof body.summary === 'object'
      ? (body.summary as Record<string, unknown>)
      : {};

  const scoresRaw = Array.isArray(body.scores) ? body.scores : [];
  const scores = scoresRaw.map((entry: Record<string, unknown>, i: number) => ({
    question_index:
      typeof entry.question_index === 'number'
        ? entry.question_index
        : typeof entry.questionIndex === 'number'
          ? entry.questionIndex
          : i + 1,
    question_text: asText(entry.question_text ?? entry.questionText),
    answer_text: asText(entry.answer_text ?? entry.answerText),
    score: Number(entry.score ?? 0),
    feedback:
      entry.feedback && typeof entry.feedback === 'object'
        ? (entry.feedback as Record<string, unknown>)
        : {},
    expected_concepts: Array.isArray(entry.expected_concepts)
      ? entry.expected_concepts.map(String)
      : Array.isArray(entry.expectedConcepts)
        ? (entry.expectedConcepts as unknown[]).map(String)
        : [],
  }));

  return {
    sessionId: asText(body.sessionId ?? body.session_id),
    summary,
    overall_score: Number(
      body.overall_score ??
        body.overallScore ??
        summary.overallScore ??
        summary.overall_score ??
        0,
    ),
    duration_seconds: Number(
      body.duration_seconds ?? body.durationSeconds ?? 0,
    ),
    scores,
  };
}
