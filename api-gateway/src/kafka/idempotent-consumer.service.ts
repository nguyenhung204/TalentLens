import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DatabaseService } from '../database';
import { runDetached } from '../common/async-utils';

export const KAFKA_PG_POOL = 'PG_POOL_KAFKA'; // token kept for backward compat in specs

/**
 * ai-service keeps its own rows in the shared `processed_events` table under
 * the event_id prefix `ai-service:` (ai-service/src/infrastructure/
 * idempotent_store.py DURABLE_KEY_PREFIX) and honours them for 7 days
 * (DEFAULT_DURABLE_TTL_SECONDS). ai-service has no durable cleanup of its own,
 * so this hourly job is the single owner of the table's cleanup and keeps those
 * rows at least that long.
 */
export const AI_SERVICE_EVENT_ID_PATTERN = 'ai-service:%';
export const AI_SERVICE_PROCESSED_EVENTS_TTL_HOURS = 7 * 24;

/**
 * Service providing idempotent message processing for Kafka consumers.
 * Before processing a message, consumers check if the event_id has already
 * been processed. This prevents duplicate handling from Kafka's at-least-once
 * delivery guarantee.
 *
 * Uses the `processed_events` table in PostgreSQL for deduplication.
 * Includes periodic TTL-based cleanup to prevent unbounded growth.
 */
@Injectable()
export class IdempotentConsumerService implements OnModuleDestroy {
  private readonly logger = new Logger(IdempotentConsumerService.name);
  private cleanupInterval: NodeJS.Timeout | null = null;
  private readonly ttlHours: number;

  constructor(
    private readonly db: DatabaseService,
    private readonly configService: ConfigService,
  ) {
    this.ttlHours = parseInt(
      this.configService.get<string>('PROCESSED_EVENTS_TTL_HOURS') ?? '72',
      10,
    );

    // Run cleanup every hour
    this.cleanupInterval = setInterval(
      () =>
        runDetached(this.logger, 'Processed events cleanup', () =>
          this.cleanupOldEvents(),
        ),
      60 * 60 * 1000,
    );
  }

  onModuleDestroy(): void {
    if (this.cleanupInterval) {
      clearInterval(this.cleanupInterval);
      this.cleanupInterval = null;
    }
  }

  /**
   * Check if an event has already been processed.
   * Returns true if the event was already processed (should skip),
   * false if it's new and should be processed.
   */
  async isAlreadyProcessed(eventId: string): Promise<boolean> {
    if (!eventId) {
      return false; // No event_id means we can't deduplicate, proceed with processing
    }

    const result = await this.db.query(
      'SELECT 1 FROM processed_events WHERE event_id = $1',
      [eventId],
    );

    return result.rowCount !== null && result.rowCount > 0;
  }

  /**
   * Mark an event as processed after successful handling.
   * Uses INSERT ... ON CONFLICT DO NOTHING for safety against races.
   */
  async markAsProcessed(eventId: string, topic: string): Promise<void> {
    if (!eventId) {
      return;
    }

    await this.db.query(
      `INSERT INTO processed_events (event_id, topic, processed_at)
       VALUES ($1, $2, NOW())
       ON CONFLICT (event_id) DO NOTHING`,
      [eventId, topic],
    );
  }

  async moveToDeadLetter(input: {
    eventId: string;
    topic: string;
    payload: unknown;
    errorMessage: string;
    retryCount?: number;
  }): Promise<void> {
    await this.db.query(
      `INSERT INTO event_dead_letters
         (source, event_id, topic, payload, error_message, retry_count)
       VALUES ($1, $2, $3, $4::jsonb, $5, $6)
       ON CONFLICT (source, event_id) DO UPDATE SET
         error_message = EXCLUDED.error_message,
         retry_count = EXCLUDED.retry_count,
         failed_at = NOW()`,
      [
        'api-gateway.kafka-consumer',
        input.eventId,
        input.topic,
        JSON.stringify(input.payload ?? null),
        input.errorMessage,
        input.retryCount ?? 1,
      ],
    );
  }

  /**
   * Cleanup gateway events older than the configured TTL, and ai-service rows
   * older than ai-service's own retention (never shorter than the gateway TTL).
   */
  private async cleanupOldEvents(): Promise<void> {
    const aiServiceTtlHours = Math.max(
      this.ttlHours,
      AI_SERVICE_PROCESSED_EVENTS_TTL_HOURS,
    );
    try {
      const result = await this.db.query(
        `DELETE FROM processed_events
         WHERE (event_id NOT LIKE $3
                AND processed_at < NOW() - INTERVAL '1 hour' * $1)
            OR (event_id LIKE $3
                AND processed_at < NOW() - INTERVAL '1 hour' * $2)`,
        [this.ttlHours, aiServiceTtlHours, AI_SERVICE_EVENT_ID_PATTERN],
      );

      if (result.rowCount && result.rowCount > 0) {
        this.logger.debug(`Cleaned up ${result.rowCount} old processed events`);
      }
    } catch (error) {
      this.logger.error(
        `Failed to cleanup old processed events: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}
