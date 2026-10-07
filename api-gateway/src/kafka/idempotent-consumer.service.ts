import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DatabaseService } from '../database';
import { runDetached } from '../common/async-utils';

export const KAFKA_PG_POOL = 'PG_POOL_KAFKA'; // token kept for backward compat in specs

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
   * Cleanup events older than the configured TTL.
   */
  private async cleanupOldEvents(): Promise<void> {
    try {
      const result = await this.db.query(
        `DELETE FROM processed_events
         WHERE processed_at < NOW() - INTERVAL '1 hour' * $1`,
        [this.ttlHours],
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
