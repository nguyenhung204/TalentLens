import {
  Injectable,
  Logger,
  OnModuleInit,
  OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Kafka, Consumer, EachMessagePayload } from 'kafkajs';
import { isTransientConsumerError, KafkaDeadLetterService } from '../kafka';
import { HandleWorkflowEventUseCase } from './application/handle-workflow-event.use-case';
import {
  TOPIC_EVALUATION_COMPLETED,
  TOPIC_QUESTION_GENERATED,
  TOPIC_STEP_FAILED,
  WORKFLOW_EVENT_TOPICS,
} from './domain/workflow-events';

// Re-exported: existing callers/specs import these from the consumer.
export { isNonAnswerAction, toAnswerStartMs } from './domain/workflow-events';
export type {
  AnswerProcessedEvent,
  EvaluationCompletedEvent,
  QuestionGeneratedEvent,
  WorkflowStepFailedEvent,
} from './domain/workflow-events';

const GROUP_ID = 'api-gateway-workflow-events';

/**
 * Kafka transport for workflow question/evaluation/answer/failure events from
 * the Workflow Service: decodes the message, hands it to
 * HandleWorkflowEventUseCase, and decides retry vs dead-letter. The offset is
 * committed by KafkaJS only after the use case returns.
 *
 * Event flow:
 *   Workflow Service → Kafka → This Consumer → use case → RealtimeGateway → WebSocket → Client
 */
@Injectable()
export class WorkflowEventsConsumer implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(WorkflowEventsConsumer.name);
  private consumer: Consumer | null = null;
  private isRunning = false;

  constructor(
    private readonly configService: ConfigService,
    private readonly handleEvent: HandleWorkflowEventUseCase,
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
      topics: [...WORKFLOW_EVENT_TOPICS],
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
      await this.handleEvent.execute(topic, raw.payload ?? raw);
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
}
