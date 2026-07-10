import {
  Injectable,
  Inject,
  Logger,
  OnModuleInit,
  OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Kafka, Consumer, EachMessagePayload } from 'kafkajs';
import { Pool } from 'pg';
import { PG_POOL } from './pg.provider';
import { IdempotentConsumerService } from '../kafka';

const TOPIC = 'audio.assembled';
const GROUP_ID = 'api-gateway-audio-assembled';

/**
 * Payload shape for audio.assembled events from the AI Service.
 */
export interface AudioAssembledEvent {
  event_id?: string;
  sessionId: string;
  questionId: string;
  minioPath: string;
  durationMs: number;
}

/**
 * Kafka consumer that listens for `audio.assembled` events published
 * by the AI Service. Updates the `interview_qa.answer_audio_path` column
 * for the corresponding session/question.
 * Implements idempotent processing via event_id deduplication.
 */
@Injectable()
export class AudioAssembledConsumer implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AudioAssembledConsumer.name);
  private consumer: Consumer | null = null;
  private isRunning = false;

  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    private readonly configService: ConfigService,
    private readonly idempotentService: IdempotentConsumerService,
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
      clientId: 'api-gateway-audio-assembled',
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
      this.logger.log('Audio assembled consumer stopped');
    }
  }

  private async handleMessage(payload: EachMessagePayload): Promise<void> {
    const { message } = payload;

    if (!message.value) {
      this.logger.warn('Received message with no value on audio.assembled');
      return;
    }

    try {
      const event = JSON.parse(
        message.value.toString(),
      ) as AudioAssembledEvent;

      // Idempotent processing: skip if already handled
      const eventId = event.event_id ?? message.key?.toString() ?? '';
      if (
        eventId &&
        (await this.idempotentService.isAlreadyProcessed(eventId))
      ) {
        this.logger.debug(
          `Skipping duplicate audio.assembled event: ${eventId}`,
        );
        return;
      }

      if (!event.sessionId || !event.questionId || !event.minioPath) {
        this.logger.warn(
          'Invalid audio.assembled event: missing sessionId, questionId, or minioPath',
        );
        return;
      }

      // Update the interview_qa record with the audio path
      const result = await this.pool.query(
        `UPDATE interview_qa
         SET answer_audio_path = $1
         WHERE session_id = $2 AND id = $3`,
        [event.minioPath, event.sessionId, event.questionId],
      );

      // If questionId is not the QA row UUID but rather matches by index,
      // try updating by session_id and question_index as a fallback
      if (result.rowCount === 0) {
        await this.pool.query(
          `UPDATE interview_qa
           SET answer_audio_path = $1
           WHERE session_id = $2 AND question_index = $3`,
          [event.minioPath, event.sessionId, parseInt(event.questionId, 10)],
        );
      }

      // Mark as processed after successful handling
      if (eventId) {
        await this.idempotentService.markAsProcessed(eventId, TOPIC);
      }

      this.logger.debug(
        `Updated audio path for session ${event.sessionId}, question ${event.questionId}`,
      );
    } catch (error) {
      this.logger.error(
        `Failed to process audio.assembled event: ${error instanceof Error ? error.message : String(error)}`,
      );
      throw error;
    }
  }
}
