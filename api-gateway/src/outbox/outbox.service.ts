import { Injectable } from '@nestjs/common';
import { PoolClient } from 'pg';
import { PublishEventParams } from './interfaces';

/**
 * OutboxService provides the transactional outbox write method.
 * Callers pass their existing pg.PoolClient (transaction handle) so the
 * outbox INSERT participates in the same DB transaction as the business data.
 */
@Injectable()
export class OutboxService {
  /**
   * Write a domain event to the outbox_events table within the caller's transaction.
   *
   * @param client - The pg PoolClient with an active transaction (BEGIN already called)
   * @param params - Event details to persist
   * @returns The generated outbox event ID
   */
  async publishEvent(
    client: PoolClient,
    params: PublishEventParams,
  ): Promise<string> {
    const { aggregateType, aggregateId, eventType, topic, payload } = params;

    const result = await client.query(
      `INSERT INTO outbox_events (aggregate_type, aggregate_id, event_type, topic, payload)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id`,
      [aggregateType, aggregateId, eventType, topic, JSON.stringify(payload)],
    );

    return result.rows[0].id as string;
  }
}
