import * as kafkajs from 'kafkajs';
import type { OutboxEvent } from './interfaces';
import { injectTraceContextToKafkaHeaders } from '../tracing-utils';
import { TimeoutError, withTimeout } from '../common/async-utils';

/**
 * Publish step of the outbox relay: runs OUTSIDE any DB transaction, with a
 * hard deadline. Messages are grouped per topic and keyed by aggregate_id;
 * KafkaJS appends messages for the same partition in array order, so
 * per-aggregate ordering within the batch is preserved.
 */
export class OutboxPublisher {
  /** A publish that timed out but is still retrying inside KafkaJS. */
  private abandonedPublish: Promise<void> | null = null;

  constructor(
    private readonly producer: kafkajs.Producer,
    private readonly publishTimeoutMs: number,
  ) {}

  get hasAbandonedPublish(): boolean {
    return this.abandonedPublish !== null;
  }

  async publish(events: OutboxEvent[]): Promise<void> {
    const byTopic = new Map<string, kafkajs.Message[]>();
    for (const event of events) {
      const messages = byTopic.get(event.topic) ?? [];
      messages.push(this.toMessage(event));
      byTopic.set(event.topic, messages);
    }
    const topicMessages = [...byTopic].map(([topic, messages]) => ({
      topic,
      messages,
    }));
    const send: Promise<unknown> =
      topicMessages.length === 1
        ? this.producer.send(topicMessages[0])
        : this.producer.sendBatch({ topicMessages });
    try {
      await withTimeout(send, this.publishTimeoutMs, 'Kafka publish');
    } catch (error) {
      if (error instanceof TimeoutError) {
        const abandoned = send.then(
          () => undefined,
          () => undefined,
        );
        this.abandonedPublish = abandoned;
        void abandoned.then(() => {
          if (this.abandonedPublish === abandoned) this.abandonedPublish = null;
        });
      }
      throw error;
    }
  }

  private toMessage(event: OutboxEvent): kafkajs.Message {
    return {
      key: event.aggregate_id,
      value: JSON.stringify(event.payload),
      headers: injectTraceContextToKafkaHeaders({
        event_id: event.id,
        event_type: event.event_type,
        aggregate_type: event.aggregate_type,
        aggregate_id: event.aggregate_id,
        created_at: new Date(event.created_at).toISOString(),
      }),
    };
  }
}
