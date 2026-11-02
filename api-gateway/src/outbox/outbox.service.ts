import { Injectable } from '@nestjs/common';
import { OutboxEventRepository } from '../database';
import type { OutboxWriteClient } from '../database/repositories/outbox-event.repository';
import { PublishEventParams } from './interfaces';

/**
 * OutboxService provides the transactional outbox write method.
 * Callers pass their existing pg.PoolClient (transaction handle) so the
 * outbox INSERT participates in the same DB transaction as the business data.
 */
@Injectable()
export class OutboxService {
  constructor(private readonly outboxEvents: OutboxEventRepository) {}

  /**
   * Write a domain event to the outbox_events table within the caller's transaction.
   *
   * @param client - The pg PoolClient with an active transaction (BEGIN already called)
   * @param params - Event details to persist
   * @returns The generated outbox event ID
   */
  async publishEvent(
    client: OutboxWriteClient,
    params: PublishEventParams,
  ): Promise<string> {
    return this.outboxEvents.insert(client, params);
  }
}
