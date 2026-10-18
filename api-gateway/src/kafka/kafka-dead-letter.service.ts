import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import type { KafkaMessage, Producer } from 'kafkajs';
import { KAFKA_PRODUCER } from '../outbox';
import { withTimeout } from '../common/async-utils';
import { IdempotentConsumerService } from './idempotent-consumer.service';

/** Shared convention with ai-service (`messaging/consumer.py`): `<topic>.dlq`. */
export const DEAD_LETTER_TOPIC_SUFFIX = '.dlq';
export const DLQ_HEADER_REASON = 'x-dlq-reason';
export const DLQ_HEADER_SOURCE_TOPIC = 'x-dlq-source-topic';
export const DLQ_HEADER_ATTEMPTS = 'x-dlq-attempts';
/** Which service parked the record (read by the admin DLQ archiver). */
export const DLQ_HEADER_SOURCE_SERVICE = 'x-dlq-source-service';

/** The shared producer retries forever during a broker outage; bound it here. */
const DEAD_LETTER_PUBLISH_TIMEOUT_MS = 10_000;
const MAX_REASON_LENGTH = 500;

export function deadLetterTopicFor(topic: string): string {
  return `${topic}${DEAD_LETTER_TOPIC_SUFFIX}`;
}

export interface DeadLetterInput {
  topic: string;
  partition: number;
  message: KafkaMessage;
  reason: string;
  eventId?: string;
  attempts?: number;
}

/**
 * Parks a permanently failing Kafka message so the partition can advance.
 *
 * Primary sink: `<topic>.dlq` with the original key/value/headers plus
 * `x-dlq-*` headers. When the producer is unavailable the message lands in
 * the `event_dead_letters` table instead, so it is never silently dropped.
 * Throws only when both sinks fail — the caller then retries the offset.
 * Logs carry topic/partition/offset/eventId only, never the payload (PII).
 */
@Injectable()
export class KafkaDeadLetterService {
  private readonly logger = new Logger(KafkaDeadLetterService.name);

  constructor(
    private readonly idempotent: IdempotentConsumerService,
    @Optional()
    @Inject(KAFKA_PRODUCER)
    private readonly producer?: Producer,
  ) {}

  async deadLetter(input: DeadLetterInput): Promise<void> {
    const reason = input.reason.slice(0, MAX_REASON_LENGTH);
    const attempts = input.attempts ?? 1;
    const ref = `topic=${input.topic} partition=${input.partition} offset=${input.message.offset} eventId=${input.eventId || '-'}`;
    try {
      await this.publish(input, reason, attempts);
      this.logger.warn(
        `Dead-lettered ${ref} to ${deadLetterTopicFor(input.topic)}: ${reason}`,
      );
      return;
    } catch (error) {
      this.logger.error(
        `DLQ publish failed ${ref}: ${error instanceof Error ? error.message : String(error)}; falling back to event_dead_letters`,
      );
    }
    await this.idempotent.moveToDeadLetter({
      eventId:
        input.eventId ||
        `${input.topic}:${input.partition}:${input.message.offset}`,
      topic: input.topic,
      payload: input.message.value?.toString() ?? null,
      errorMessage: reason,
      retryCount: attempts,
    });
    this.logger.warn(`Dead-lettered ${ref} to event_dead_letters: ${reason}`);
  }

  private async publish(
    input: DeadLetterInput,
    reason: string,
    attempts: number,
  ): Promise<void> {
    if (!this.producer) throw new Error('Kafka producer unavailable');
    const send = this.producer.send({
      topic: deadLetterTopicFor(input.topic),
      messages: [
        {
          key: input.message.key,
          value: input.message.value,
          headers: {
            ...(input.message.headers ?? {}),
            [DLQ_HEADER_REASON]: reason,
            [DLQ_HEADER_SOURCE_TOPIC]: input.topic,
            [DLQ_HEADER_ATTEMPTS]: String(attempts),
            [DLQ_HEADER_SOURCE_SERVICE]: 'api-gateway',
          },
        },
      ],
    });
    await withTimeout(send, DEAD_LETTER_PUBLISH_TIMEOUT_MS, 'DLQ publish');
  }
}
