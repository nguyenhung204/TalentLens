import type { Logger } from '@nestjs/common';
import {
  ClaimedOutboxEvent,
  DeadLetterRepository,
  OutboxEventRepository,
  TransactionManager,
} from '../database';
import {
  decideFailure,
  errorText,
  MAX_RETRY_COUNT,
} from './domain/outbox-retry-policy';

/**
 * Settle step of the outbox relay: records each leased event's outcome. Every
 * write is guarded by the lease token; markFailed and the dead-letter upsert
 * share one transaction.
 */
export class OutboxSettler {
  constructor(
    private readonly outboxEvents: OutboxEventRepository,
    private readonly deadLetters: DeadLetterRepository,
    private readonly tx: TransactionManager,
    private readonly logger: Logger,
  ) {}

  async markProcessed(events: ClaimedOutboxEvent[]): Promise<void> {
    await this.outboxEvents.markProcessed(
      events.map((event) => event.id),
      events[0].lease_token,
    );
  }

  async failAll(events: ClaimedOutboxEvent[], error: unknown): Promise<void> {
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
    const decision = decideFailure(event.event_type, event.retry_count);

    if (decision.kind === 'retain') {
      // Never discard the event that can repair a committed session whose
      // direct gRPC workflow start failed.
      await this.outboxEvents.scheduleRetry(
        event.id,
        event.lease_token,
        decision.retryCount,
        errorMessage,
        decision.delayMs,
      );
      this.logger.error(
        `Workflow-start outbox event ${event.id} is still failing; retaining it for retry: ${errorMessage}`,
      );
      return;
    }

    if (decision.kind === 'dead_letter') {
      await this.tx.execute(async (client) => {
        const updated = await this.outboxEvents.markFailed(
          client,
          event.id,
          event.lease_token,
          decision.retryCount,
          errorMessage,
        );
        if (updated > 0) {
          await this.deadLetters.upsertOutboxFailure(client, {
            source: 'api-gateway.outbox',
            eventId: event.id,
            topic: event.topic,
            aggregateType: event.aggregate_type,
            aggregateId: event.aggregate_id,
            eventType: event.event_type,
            payloadJson: JSON.stringify(event.payload),
            errorMessage,
            retryCount: decision.retryCount,
          });
        }
      });
      this.logger.warn(
        `Outbox event ${event.id} permanently failed after ${MAX_RETRY_COUNT} retries: ${errorMessage}`,
      );
      return;
    }

    await this.outboxEvents.scheduleRetry(
      event.id,
      event.lease_token,
      decision.retryCount,
      errorMessage,
      decision.delayMs,
    );
    this.logger.warn(
      `Outbox event ${event.id} failed (retry ${decision.retryCount}/${MAX_RETRY_COUNT}): ${errorMessage}`,
    );
  }
}
