import {
  Injectable,
  Logger,
  OnModuleInit,
  OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Kafka, Consumer, EachMessagePayload } from 'kafkajs';
import { CvService } from './cv.service';
import { CvProcessedEvent } from './interfaces';
import { IdempotentConsumerService } from '../kafka';

const CV_PROCESSED_TOPIC = 'cv.processed';
const CONSUMER_GROUP_ID = 'api-gateway-cv-consumer';

/**
 * Kafka consumer for `cv.processed` events emitted by the AI Service after
 * text extraction. Delegates all business work — including WebSocket
 * progress emissions — to {@link CvService.handleCvProcessedEvent} so the
 * frontend sees exactly one event per pipeline step regardless of how many
 * consumers are running.
 *
 * Idempotency is enforced by {@link IdempotentConsumerService} via the
 * `processed_events` table, so a rebalance replay doesn't cause duplicate
 * DB writes or duplicate WS emissions.
 */
@Injectable()
export class CvConsumer implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(CvConsumer.name);
  private consumer: Consumer;

  constructor(
    private readonly configService: ConfigService,
    private readonly cvService: CvService,
    private readonly idempotentService: IdempotentConsumerService,
  ) {
    const brokers = (
      this.configService.get<string>('KAFKA_BROKERS') ?? 'kafka:9092'
    ).split(',');

    const kafka = new Kafka({
      clientId: 'api-gateway-cv-consumer',
      brokers,
      retry: {
        initialRetryTime: 300,
        retries: 5,
      },
    });

    this.consumer = kafka.consumer({ groupId: CONSUMER_GROUP_ID });
  }

  async onModuleInit(): Promise<void> {
    try {
      await this.consumer.connect();
      await this.consumer.subscribe({
        topic: CV_PROCESSED_TOPIC,
        fromBeginning: false,
      });

      await this.consumer.run({
        eachMessage: async (payload: EachMessagePayload) => {
          await this.handleMessage(payload);
        },
      });

      this.logger.log(`Subscribed to ${CV_PROCESSED_TOPIC} topic`);
    } catch (error) {
      this.logger.error(
        `Failed to initialize CV consumer: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  async onModuleDestroy(): Promise<void> {
    try {
      await this.consumer.disconnect();
      this.logger.log('CV consumer disconnected');
    } catch (error) {
      this.logger.error(
        `Error disconnecting CV consumer: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  private async handleMessage(payload: EachMessagePayload): Promise<void> {
    const { message } = payload;

    if (!message.value) {
      this.logger.warn('Received empty message on cv.processed topic');
      return;
    }

    try {
      const event = JSON.parse(message.value.toString()) as CvProcessedEvent & {
        event_id?: string;
      };

      // Idempotent processing: skip if already handled
      const eventId = event.event_id ?? message.key?.toString() ?? '';
      if (
        eventId &&
        (await this.idempotentService.isAlreadyProcessed(eventId))
      ) {
        this.logger.debug(`Skipping duplicate cv.processed event: ${eventId}`);
        return;
      }

      if (!event.fileId || !event.structuredData || !event.userId) {
        this.logger.warn(
          'Invalid cv.processed event: missing fileId/userId/structuredData',
        );
        return;
      }

      // Single source of truth: CvService emits the WS progress events.
      await this.cvService.handleCvProcessedEvent(event);

      if (eventId) {
        await this.idempotentService.markAsProcessed(
          eventId,
          CV_PROCESSED_TOPIC,
        );
      }
    } catch (error) {
      this.logger.error(
        `Error processing cv.processed message: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}
