import {
  Injectable,
  Inject,
  Logger,
  OnModuleInit,
  OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import * as kafkajs from 'kafkajs';
import { KAFKA_PRODUCER } from './kafka.provider';
import type { OutboxEvent } from './interfaces';
import { DatabaseService } from '../database';
import { injectTraceContextToKafkaHeaders } from '../tracing-utils';
import { runDetached, TimeoutError, withTimeout } from '../common/async-utils';

const MAX_RETRY_COUNT = 5;
const MAX_RETRY_DELAY_MS = 5 * 60 * 1000;
const DEFAULT_PUBLISH_TIMEOUT_MS = 10_000;
const DEFAULT_LEASE_SECONDS = 120;

type ClaimedOutboxEvent = OutboxEvent & { lease_token: string };

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * OutboxRelayWorker polls the outbox_events table for pending events and publishes
 * them to Kafka.
 *
 * Lease pattern (mirrors AnswerSubmissionRelayWorker): one autocommit
 * UPDATE ... FROM (SELECT ... FOR UPDATE SKIP LOCKED) claims a batch by pushing
 * next_attempt_at forward by the lease and stamping a lease_token, so multiple
 * pods never publish the same row concurrently. Kafka is then called OUTSIDE
 * any transaction with a hard timeout, so a broker outage can no longer pin a
 * pooled connection or hold row locks. Outcomes are written back guarded by
 * the lease token; if a pod dies mid-publish the lease simply expires and
 * another pod republishes (at-least-once; consumers dedupe by event_id).
 *
 * On failure, increments retry_count and records the next eligible attempt. After MAX_RETRY_COUNT
 * failures, ordinary events are marked as 'failed'. session.created is retained
 * indefinitely because it is the durable recovery path for workflow startup.
 */
@Injectable()
export class OutboxRelayWorker implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(OutboxRelayWorker.name);
  private pollInterval: ReturnType<typeof setInterval> | null = null;
  private isPolling = false;
  /** A publish that timed out but is still retrying inside KafkaJS. */
  private abandonedPublish: Promise<void> | null = null;
  private readonly pollIntervalMs: number;
  private readonly batchSize: number;
  private readonly publishTimeoutMs: number;
  private readonly leaseSeconds: number;

  constructor(
    private readonly db: DatabaseService,
    @Inject(KAFKA_PRODUCER) private readonly kafkaProducer: kafkajs.Producer,
    private readonly configService: ConfigService,
  ) {
    this.pollIntervalMs =
      Number(this.configService.get<string>('OUTBOX_POLL_INTERVAL_MS')) || 2000;
    this.batchSize =
      Number(this.configService.get<string>('OUTBOX_BATCH_SIZE')) || 20;
    this.publishTimeoutMs =
      Number(this.configService.get<string>('OUTBOX_PUBLISH_TIMEOUT_MS')) ||
      DEFAULT_PUBLISH_TIMEOUT_MS;
    // The lease must outlive a batch publish plus the one-by-one fallback.
    this.leaseSeconds = Math.max(
      Number(this.configService.get<string>('OUTBOX_LEASE_SECONDS')) ||
        DEFAULT_LEASE_SECONDS,
      Math.ceil((this.publishTimeoutMs * 3) / 1000),
    );
  }

  onModuleInit(): void {
    this.startPolling();
  }

  onModuleDestroy(): void {
    this.stopPolling();
  }

  startPolling(): void {
    if (this.pollInterval) return;
    this.logger.log(
      `Starting outbox relay worker (interval=${this.pollIntervalMs}ms, batch=${this.batchSize}, publishTimeout=${this.publishTimeoutMs}ms, lease=${this.leaseSeconds}s)`,
    );
    this.pollInterval = setInterval(() => {
      runDetached(this.logger, 'Outbox relay poll', () => this.poll());
    }, this.pollIntervalMs);
  }

  stopPolling(): void {
    if (this.pollInterval) {
      clearInterval(this.pollInterval);
      this.pollInterval = null;
    }
  }

  /**
   * Claim a leased batch, publish it outside any DB transaction, then record
   * the per-event outcome.
   */
  async poll(): Promise<void> {
    if (this.isPolling) return;
    if (this.abandonedPublish) {
      // Kafka is still working on a publish that already timed out. Do not
      // stack another background send on top of it; pending rows stay in the
      // table and are retried once the broker recovers.
      return;
    }
    this.isPolling = true;

    try {
      const events = await this.claimBatch();
      if (events.length === 0) return;

      this.logger.debug(`Processing ${events.length} outbox events`);
      await this.publishClaimed(events);
    } catch (error) {
      this.logger.error('Outbox relay poll failed', error);
    } finally {
      this.isPolling = false;
    }
  }

  private async claimBatch(): Promise<ClaimedOutboxEvent[]> {
    const leaseToken = randomUUID();
    const result = await this.db.query<ClaimedOutboxEvent & { due_at: Date }>(
      `WITH claimable AS (
         SELECT id, next_attempt_at AS due_at
         FROM outbox_events
         WHERE status = 'pending'
           AND next_attempt_at <= NOW()
         ORDER BY next_attempt_at ASC, created_at ASC
         LIMIT $1
         FOR UPDATE SKIP LOCKED
       )
       UPDATE outbox_events o
       SET lease_token = $2,
           next_attempt_at = NOW() + ($3 * INTERVAL '1 second')
       FROM claimable
       WHERE o.id = claimable.id
       RETURNING o.id, o.aggregate_type, o.aggregate_id, o.event_type, o.topic,
                 o.payload, o.status, o.created_at, o.processed_at,
                 o.retry_count, o.error_message, o.next_attempt_at,
                 o.lease_token, claimable.due_at`,
      [this.batchSize, leaseToken, this.leaseSeconds],
    );
    // UPDATE ... RETURNING does not preserve the CTE order; restore it so
    // per-aggregate ordering survives into the Kafka batch.
    return [...(result?.rows ?? [])]
      .sort(
        (a, b) =>
          new Date(a.due_at).getTime() - new Date(b.due_at).getTime() ||
          new Date(a.created_at).getTime() - new Date(b.created_at).getTime(),
      )
      .map(({ due_at: _dueAt, ...event }) => event);
  }

  private async publishClaimed(events: ClaimedOutboxEvent[]): Promise<void> {
    try {
      await this.sendWithTimeout(events);
      await this.markProcessed(events);
      return;
    } catch (error) {
      if (events.length === 1 || error instanceof TimeoutError) {
        await this.failAll(events, error);
        return;
      }
      this.logger.warn(
        `Outbox batch publish failed (${errorText(error)}); isolating ${events.length} events`,
      );
    }

    // A non-timeout batch failure may be caused by one bad record (e.g. too
    // large). Retry one by one so healthy events are not held hostage, but
    // stop at the first timeout: that means the broker itself is unhealthy.
    for (let i = 0; i < events.length; i += 1) {
      const event = events[i];
      try {
        await this.sendWithTimeout([event]);
        await this.markProcessed([event]);
      } catch (error) {
        if (error instanceof TimeoutError) {
          await this.failAll(events.slice(i), error);
          return;
        }
        await this.failAll([event], error);
      }
    }
  }

  /**
   * Publish with a hard deadline. Messages are grouped per topic and keyed by
   * aggregate_id; KafkaJS appends messages for the same partition in array
   * order, so per-aggregate ordering within the batch is preserved.
   */
  private async sendWithTimeout(events: OutboxEvent[]): Promise<void> {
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
        ? this.kafkaProducer.send(topicMessages[0])
        : this.kafkaProducer.sendBatch({ topicMessages });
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

  private async markProcessed(events: ClaimedOutboxEvent[]): Promise<void> {
    await this.db.query(
      `UPDATE outbox_events
       SET status = 'processed', processed_at = NOW(), lease_token = NULL
       WHERE id = ANY($1::uuid[]) AND lease_token = $2`,
      [events.map((event) => event.id), events[0].lease_token],
    );
  }

  private async failAll(
    events: ClaimedOutboxEvent[],
    error: unknown,
  ): Promise<void> {
    const message = errorText(error);
    for (const event of events) {
      try {
        await this.handleFailure(event, message);
      } catch (dbError) {
        // The lease expires on its own; the event will simply be retried.
        this.logger.error(
          `Failed to record outbox failure for ${event.id}: ${errorText(dbError)}`,
        );
      }
    }
  }

  private async handleFailure(
    event: ClaimedOutboxEvent,
    errorMessage: string,
  ): Promise<void> {
    const newRetryCount = event.retry_count + 1;
    const retriesExhausted = newRetryCount >= MAX_RETRY_COUNT;

    if (retriesExhausted && event.event_type === 'session.created') {
      // Never discard the event that can repair a committed session whose direct
      // gRPC workflow start failed. Keep its retry count capped and retry at the
      // maximum bounded delay.
      const cappedRetryCount = MAX_RETRY_COUNT - 1;
      await this.db.query(
        `UPDATE outbox_events
         SET retry_count = $1, error_message = $2,
             next_attempt_at = NOW() + ($3 * INTERVAL '1 millisecond'),
             lease_token = NULL
         WHERE id = $4 AND lease_token = $5`,
        [
          cappedRetryCount,
          errorMessage,
          MAX_RETRY_DELAY_MS,
          event.id,
          event.lease_token,
        ],
      );
      this.logger.error(
        `Workflow-start outbox event ${event.id} is still failing; retaining it for retry: ${errorMessage}`,
      );
      return;
    }

    if (retriesExhausted) {
      const client = await this.db.getClient();
      try {
        await client.query('BEGIN');
        const updated = await client.query(
          `UPDATE outbox_events
           SET status = 'failed', retry_count = $1, error_message = $2,
               lease_token = NULL
           WHERE id = $3 AND lease_token = $4`,
          [newRetryCount, errorMessage, event.id, event.lease_token],
        );
        if ((updated?.rowCount ?? 0) > 0) {
          await client.query(
            `INSERT INTO event_dead_letters (
               source, event_id, topic, aggregate_type, aggregate_id, event_type,
               payload, error_message, retry_count
             ) VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9)
             ON CONFLICT (source, event_id) DO UPDATE SET
               error_message = EXCLUDED.error_message,
               retry_count = EXCLUDED.retry_count,
               failed_at = NOW()`,
            [
              'api-gateway.outbox',
              event.id,
              event.topic,
              event.aggregate_type,
              event.aggregate_id,
              event.event_type,
              JSON.stringify(event.payload),
              errorMessage,
              newRetryCount,
            ],
          );
        }
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw error;
      } finally {
        client.release();
      }
      this.logger.warn(
        `Outbox event ${event.id} permanently failed after ${MAX_RETRY_COUNT} retries: ${errorMessage}`,
      );
    } else {
      const delayMs = Math.min(MAX_RETRY_DELAY_MS, 2 ** newRetryCount * 1000);
      await this.db.query(
        `UPDATE outbox_events
         SET retry_count = $1, error_message = $2,
             next_attempt_at = NOW() + ($3 * INTERVAL '1 millisecond'),
             lease_token = NULL
         WHERE id = $4 AND lease_token = $5`,
        [newRetryCount, errorMessage, delayMs, event.id, event.lease_token],
      );
      this.logger.warn(
        `Outbox event ${event.id} failed (retry ${newRetryCount}/${MAX_RETRY_COUNT}): ${errorMessage}`,
      );
    }
  }
}
