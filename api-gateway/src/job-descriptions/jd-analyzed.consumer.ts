import {
  Injectable,
  Logger,
  OnModuleInit,
  OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Kafka, Consumer, EachMessagePayload } from 'kafkajs';
import { JDService } from './jd.service';
import { IdempotentConsumerService } from '../kafka';

const JD_ANALYZED_TOPIC = 'job_description.analyzed';
const CONSUMER_GROUP_ID = 'api-gateway-jd-analyzed';

/**
 * Kafka consumer that listens for `job_description.analyzed` events
 * published by the AI Service. Updates competencies and analysis_status.
 * Implements idempotent processing via event_id deduplication.
 */
@Injectable()
export class JDAnalyzedConsumer implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(JDAnalyzedConsumer.name);
  private consumer: Consumer;

  constructor(
    private readonly jdService: JDService,
    private readonly configService: ConfigService,
    private readonly idempotentService: IdempotentConsumerService,
  ) {
    const brokers = (
      this.configService.get<string>('KAFKA_BROKERS') ?? 'kafka:9092'
    ).split(',');

    const kafka = new Kafka({
      clientId: 'api-gateway-jd-consumer',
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
        topic: JD_ANALYZED_TOPIC,
        fromBeginning: false,
      });

      await this.consumer.run({
        eachMessage: async (payload: EachMessagePayload) => {
          await this.handleMessage(payload);
        },
      });

      this.logger.log('JD analyzed consumer started');
    } catch (error) {
      this.logger.error('Failed to start JD analyzed consumer', error);
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.consumer.disconnect();
  }

  private async handleMessage(payload: EachMessagePayload): Promise<void> {
    const { message } = payload;

    if (!message.value) {
      this.logger.warn('Received empty message on job_description.analyzed');
      return;
    }

    try {
      const event = JSON.parse(message.value.toString()) as {
        event_id?: string;
        jdId: string;
        competencies: Record<string, unknown>;
        skills?: string[];
      };

      // Idempotent processing: skip if already handled
      const eventId = event.event_id ?? message.key?.toString() ?? '';
      if (
        eventId &&
        (await this.idempotentService.isAlreadyProcessed(eventId))
      ) {
        this.logger.debug(
          `Skipping duplicate job_description.analyzed event: ${eventId}`,
        );
        return;
      }

      if (!event.jdId) {
        this.logger.warn(
          'Received job_description.analyzed event without jdId',
        );
        return;
      }

      const competencies = {
        ...event.competencies,
        ...(event.skills ? { skills: event.skills } : {}),
      };

      await this.jdService.handleAnalyzedEvent(event.jdId, competencies);

      // Mark as processed after successful handling
      if (eventId) {
        await this.idempotentService.markAsProcessed(
          eventId,
          JD_ANALYZED_TOPIC,
        );
      }

      this.logger.debug(
        `Updated job description ${event.jdId} with analysis results`,
      );
    } catch (error) {
      this.logger.error(
        'Failed to process job_description.analyzed event',
        error,
      );
    }
  }
}
