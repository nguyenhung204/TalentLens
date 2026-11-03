import { Inject, Injectable } from '@nestjs/common';
import type { Producer } from 'kafkajs';
import { KAFKA_PRODUCER } from '../../outbox';
import { withTimeout } from '../../common/async-utils';
import type { OfflineReadyPublisher } from '../application/ports/offline-ready-publisher.port';

export const OFFLINE_READY_TOPIC = 'stt.offline.ready';
const OFFLINE_READY_PUBLISH_TIMEOUT_MS = 10_000;

/** Publishes stt.offline.ready on the shared gateway Kafka producer. */
@Injectable()
export class KafkaOfflineReadyPublisher implements OfflineReadyPublisher {
  constructor(@Inject(KAFKA_PRODUCER) private readonly producer: Producer) {}

  async publish(sessionId: string): Promise<void> {
    // Bounded: the shared idempotent producer retries indefinitely during a
    // broker outage, and this runs inside the consumer's message handler.
    // Temporal's timer is the fallback when this signal is missed.
    const send = this.producer.send({
      topic: OFFLINE_READY_TOPIC,
      messages: [
        {
          key: sessionId,
          value: JSON.stringify({
            event_type: 'stt.offline.ready',
            sessionId,
            session_id: sessionId,
          }),
        },
      ],
    });
    await withTimeout(send, OFFLINE_READY_PUBLISH_TIMEOUT_MS, 'Kafka publish');
  }
}
