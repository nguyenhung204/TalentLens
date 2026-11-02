import { Injectable } from '@nestjs/common';
import { BaseRepository } from '../base.repository';

/**
 * Persistence boundary for processed_events: the dedupe ledger behind
 * at-least-once Kafka consumers.
 */
@Injectable()
export class ProcessedEventRepository extends BaseRepository {
  async exists(eventId: string): Promise<boolean> {
    const result = await this.query(
      'SELECT 1 FROM processed_events WHERE event_id = $1',
      [eventId],
    );
    return result.rowCount !== null && result.rowCount > 0;
  }

  /** Idempotent insert (ON CONFLICT DO NOTHING) safe against races. */
  async markProcessed(eventId: string, topic: string): Promise<void> {
    await this.query(
      `INSERT INTO processed_events (event_id, topic, processed_at)
       VALUES ($1, $2, NOW())
       ON CONFLICT (event_id) DO NOTHING`,
      [eventId, topic],
    );
  }

  /** Forget a gateway-owned marker (never ai-service rows) so a replay is not skipped. */
  async clearGatewayMarker(eventId: string): Promise<void> {
    await this.query(
      `DELETE FROM processed_events WHERE event_id = $1 AND event_id NOT LIKE 'ai-service:%'`,
      [eventId],
    );
  }

  /**
   * TTL cleanup: gateway rows older than `ttlHours`, rows matching
   * `externalPattern` older than `externalTtlHours`. Returns rows deleted.
   */
  async deleteExpired(
    ttlHours: number,
    externalTtlHours: number,
    externalPattern: string,
  ): Promise<number | null> {
    const result = await this.query(
      `DELETE FROM processed_events
         WHERE (event_id NOT LIKE $3
                AND processed_at < NOW() - INTERVAL '1 hour' * $1)
            OR (event_id LIKE $3
                AND processed_at < NOW() - INTERVAL '1 hour' * $2)`,
      [ttlHours, externalTtlHours, externalPattern],
    );
    return result.rowCount;
  }
}
