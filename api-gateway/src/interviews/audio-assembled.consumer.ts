import {
  Injectable,
  Logger,
  OnModuleInit,
  OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Kafka, Consumer, EachMessagePayload } from 'kafkajs';
import {
  IdempotentConsumerService,
  isTransientConsumerError,
  KafkaDeadLetterService,
} from '../kafka';
import { HandleAudioAssembledUseCase } from './application/handle-audio-assembled.use-case';
import { normalizeAudioAssembledEvent } from './domain/audio-assembled-event';

// Re-exported: existing callers/specs import these from the consumer.
export {
  buildSttFeedback,
  shouldPreferOffline,
} from './domain/audio-assembled-transcript';
export type { SttFeedback } from './domain/audio-assembled-transcript';
export type { AudioAssembledEvent } from './domain/audio-assembled-event';

const TOPIC = 'audio.assembled';
const GROUP_ID = 'api-gateway-audio-assembled';

/**
 * Kafka transport for `audio.assembled` events published by the AI Service:
 * decodes the message, dedupes by event_id (idempotency ledger), hands the
 * event to HandleAudioAssembledUseCase and marks it processed afterwards
 * (including skips) so a poison message is not re-delivered.
 */
@Injectable()
export class AudioAssembledConsumer implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AudioAssembledConsumer.name);
  private consumer: Consumer | null = null;
  private isRunning = false;

  constructor(
    private readonly configService: ConfigService,
    private readonly idempotentService: IdempotentConsumerService,
    private readonly deadLetters: KafkaDeadLetterService,
    private readonly handleAudio: HandleAudioAssembledUseCase,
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

    let eventId = message.key?.toString() ?? '';
    try {
      const event = normalizeAudioAssembledEvent(
        JSON.parse(message.value.toString()) as Record<string, unknown>,
      );

      // Idempotent processing: skip if already handled
      eventId = event.event_id ?? eventId;
      if (
        eventId &&
        (await this.idempotentService.isAlreadyProcessed(eventId))
      ) {
        this.logger.debug(
          `Skipping duplicate audio.assembled event: ${eventId}`,
        );
        return;
      }

      const outcome = await this.handleAudio.execute(event);

      // Mark as processed after handling (including a skip for a missing
      // live submission) so the poison message is not re-delivered. Invalid
      // and non-answer events stay unmarked, as before.
      if (
        eventId &&
        (outcome === 'handled' || outcome === 'skipped_no_submission')
      ) {
        await this.idempotentService.markAsProcessed(eventId, TOPIC);
      }
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      // Only rethrow (and let KafkaJS retry the offset) when a retry can
      // actually succeed.
      if (isTransientConsumerError(error)) {
        this.logger.error(
          `Transient failure on audio.assembled offset=${message.offset} eventId=${eventId || '-'}; retrying: ${reason}`,
        );
        throw error;
      }
      // Decode/validation/business errors fail identically on every retry:
      // park the message so the partition keeps moving.
      await this.deadLetters.deadLetter({
        topic: payload.topic,
        partition: payload.partition,
        message,
        reason,
        eventId,
      });
      if (eventId) await this.idempotentService.markAsProcessed(eventId, TOPIC);
    }
  }
}
