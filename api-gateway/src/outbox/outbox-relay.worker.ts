import {
  Injectable,
  Inject,
  Logger,
  OnModuleInit,
  OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PoolClient } from 'pg';
import * as kafkajs from 'kafkajs';
import { KAFKA_PRODUCER } from './kafka.provider';
import type { OutboxEvent } from './interfaces';
import { DatabaseService } from '../database';
import { injectTraceContextToKafkaHeaders } from '../tracing-utils';

const MAX_RETRY_COUNT = 5;
const MAX_RETRY_DELAY_MS = 5 * 60 * 1000;

/**
 * OutboxRelayWorker polls the outbox_events table for pending events and publishes
 * them to Kafka. Uses SELECT ... FOR UPDATE SKIP LOCKED to prevent multiple
 * NestJS instances from processing the same event (critical for horizontal scaling).
 *
 * After publishing, marks rows as 'processed' within the same transaction.
 * On failure, increments retry_count and records the next eligible attempt. After MAX_RETRY_COUNT
 * failures, ordinary events are marked as 'failed'. session.created is retained
 * indefinitely because it is the durable recovery path for workflow startup.
 */
@Injectable()
export class OutboxRelayWorker implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(OutboxRelayWorker.name);
  private pollInterval: ReturnType<typeof setInterval> | null = null;
  private isPolling = false;
  private readonly pollIntervalMs: number;
  private readonly batchSize: number;

  constructor(
    private readonly db: DatabaseService,
    @Inject(KAFKA_PRODUCER) private readonly kafkaProducer: kafkajs.Producer,
    private readonly configService: ConfigService,
  ) {
    this.pollIntervalMs =
      Number(this.configService.get<string>('OUTBOX_POLL_INTERVAL_MS')) || 2000;
    this.batchSize =
      Number(this.configService.get<string>('OUTBOX_BATCH_SIZE')) || 20;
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
      `Starting outbox relay worker (interval=${this.pollIntervalMs}ms, batch=${this.batchSize})`,
    );
    this.pollInterval = setInterval(() => {
      void this.poll();
    }, this.pollIntervalMs);
  }

  stopPolling(): void {
    if (this.pollInterval) {
      clearInterval(this.pollInterval);
      this.pollInterval = null;
    }
  }

  /**
   * Poll for pending outbox events and publish them to Kafka.
   * Uses FOR UPDATE SKIP LOCKED to avoid contention between multiple pods.
   */
  async poll(): Promise<void> {
    if (this.isPolling) return;
    this.isPolling = true;

    try {
      const client = await this.db.getClient();
      try {
        await client.query('BEGIN');

        // SELECT pending events, locking them so other pods skip them
        const result = await client.query<OutboxEvent>(
          `SELECT id, aggregate_type, aggregate_id, event_type, topic, payload, status,
                  created_at, processed_at, retry_count, error_message, next_attempt_at
           FROM outbox_events
           WHERE status = 'pending'
             AND next_attempt_at <= NOW()
           ORDER BY next_attempt_at ASC, created_at ASC
           LIMIT $1
           FOR UPDATE SKIP LOCKED`,
          [this.batchSize],
        );

        const events = result.rows;

        if (events.length === 0) {
          await client.query('COMMIT');
          return;
        }

        this.logger.debug(`Processing ${events.length} outbox events`);

        for (const event of events) {
          try {
            await this.publishToKafka(event);
            await this.markProcessed(client, event.id);
          } catch (error) {
            const errorMessage =
              error instanceof Error ? error.message : String(error);
            await this.handleFailure(client, event, errorMessage);
          }
        }

        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        this.logger.error('Outbox relay poll failed', error);
      } finally {
        client.release();
      }
    } catch (error) {
      this.logger.error(
        'Failed to acquire DB connection for outbox relay',
        error,
      );
    } finally {
      this.isPolling = false;
    }
  }

  private async publishToKafka(event: OutboxEvent): Promise<void> {
    await this.kafkaProducer.send({
      topic: event.topic,
      messages: [
        {
          key: event.aggregate_id,
          value: JSON.stringify(event.payload),
          headers: injectTraceContextToKafkaHeaders({
            event_id: event.id,
            event_type: event.event_type,
            aggregate_type: event.aggregate_type,
            aggregate_id: event.aggregate_id,
            created_at: event.created_at.toISOString(),
          }),
        },
      ],
    });
  }

  private async markProcessed(
    client: PoolClient,
    eventId: string,
  ): Promise<void> {
    await client.query(
      `UPDATE outbox_events
       SET status = 'processed', processed_at = NOW()
       WHERE id = $1`,
      [eventId],
    );
  }

  private async handleFailure(
    client: PoolClient,
    event: OutboxEvent,
    errorMessage: string,
  ): Promise<void> {
    const newRetryCount = event.retry_count + 1;

    if (
      event.event_type === 'session.created' &&
      newRetryCount >= MAX_RETRY_COUNT
    ) {
      // Never discard the event that can repair a committed session whose direct
      // gRPC workflow start failed. Keep its retry count capped and retry at the
      // maximum bounded delay.
      const cappedRetryCount = MAX_RETRY_COUNT - 1;
      await client.query(
        `UPDATE outbox_events
         SET retry_count = $1, error_message = $2,
             next_attempt_at = NOW() + ($3 * INTERVAL '1 millisecond')
         WHERE id = $4`,
        [cappedRetryCount, errorMessage, MAX_RETRY_DELAY_MS, event.id],
      );
      this.logger.error(
        `Workflow-start outbox event ${event.id} is still failing; retaining it for retry: ${errorMessage}`,
      );
      return;
    }

    if (newRetryCount >= MAX_RETRY_COUNT) {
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
      await client.query(
        `UPDATE outbox_events
         SET status = 'failed', retry_count = $1, error_message = $2
         WHERE id = $3`,
        [newRetryCount, errorMessage, event.id],
      );
      this.logger.warn(
        `Outbox event ${event.id} permanently failed after ${MAX_RETRY_COUNT} retries: ${errorMessage}`,
      );
    } else {
      const delayMs = Math.min(
        MAX_RETRY_DELAY_MS,
        2 ** newRetryCount * 1000,
      );
      await client.query(
        `UPDATE outbox_events
         SET retry_count = $1, error_message = $2,
             next_attempt_at = NOW() + ($3 * INTERVAL '1 millisecond')
         WHERE id = $4`,
        [newRetryCount, errorMessage, delayMs, event.id],
      );
      this.logger.warn(
        `Outbox event ${event.id} failed (retry ${newRetryCount}/${MAX_RETRY_COUNT}): ${errorMessage}`,
      );
    }
  }
}
