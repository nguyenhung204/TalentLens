import {
  ConflictException,
  HttpException,
  Inject,
  Injectable,
  Logger,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { Producer } from 'kafkajs';
import {
  DeadLetterRepository,
  OutboxEventRepository,
  ProcessedEventRepository,
  TransactionManager,
} from '../../database';
import { KAFKA_PRODUCER } from '../../outbox';
import { withTimeout } from '../../common/async-utils';
import { AdminAuditService } from '../admin-audit.service';
import { adminError } from '../admin-errors';
import { replayHeaders, replayValue, toSummary } from '../dead-letter.policy';
import type { DeadLetterRow, DeadLetterSummary } from '../dead-letter.types';
import {
  consumerEventId,
  isDiscarded,
  isParkedByGateway,
  isReplayableViaOutbox,
} from '../domain/dead-letter-rules';
import type { TxClient } from '../tx-client';
import { findDeadLetter } from './dead-letter-lookup';
import { lockAndRun } from './locked-dead-letter';

const REPLAY_PUBLISH_TIMEOUT_MS = 10_000;

/**
 * Options of a replay started from the outbox retry (E5): the dead letter
 * must still be open and the outbox row still `failed` once locked, else 409
 * NOT_FAILED. Without it a second admin racing the first would fall through
 * to a direct Kafka publish (duplicate message + second audit).
 */
export interface ReplayOptions {
  requireFailedOutbox?: boolean;
}

/**
 * Replay one parked event to its original topic.
 *
 * Order (characterized, do not reorder):
 * 1. preview row (outside tx) -> 409 when discarded;
 * 2. clear the gateway "already processed" marker BEFORE the tx: the consumer
 *    may read the replayed record before our COMMIT and must not see a stale
 *    marker then;
 * 3. `lockAndRun`: FOR UPDATE NOWAIT lock -> republish (outbox re-arm, else
 *    Kafka publish — deliberately INSIDE the tx) -> markReplayed -> audit.
 */
@Injectable()
export class ReplayDeadLetterUseCase {
  private readonly logger = new Logger(ReplayDeadLetterUseCase.name);

  constructor(
    private readonly deadLetters: DeadLetterRepository,
    private readonly outboxEvents: OutboxEventRepository,
    private readonly processedEvents: ProcessedEventRepository,
    private readonly tx: TransactionManager,
    private readonly audit: AdminAuditService,
    @Optional()
    @Inject(KAFKA_PRODUCER)
    private readonly producer?: Producer,
  ) {}

  async execute(
    id: string,
    actorUserId: string,
    batch = false,
    options: ReplayOptions = {},
  ): Promise<DeadLetterSummary> {
    const preview = await findDeadLetter(this.deadLetters, id);
    if (isDiscarded(preview)) {
      throw new ConflictException(
        'Dead letter was discarded and cannot be replayed',
      );
    }
    await this.clearGatewayMarker(preview);

    const updated = await lockAndRun(
      this.tx,
      this.deadLetters,
      id,
      async (client, row) => {
        if (isDiscarded(row)) {
          throw new ConflictException(
            'Dead letter was discarded and cannot be replayed',
          );
        }
        if (options.requireFailedOutbox && row.resolution) throw notFailed();
        const via = await this.republish(
          client,
          row,
          actorUserId,
          options.requireFailedOutbox === true,
        );
        const updatedRow = await this.deadLetters.markReplayed(
          client,
          id,
          actorUserId,
        );
        await this.audit.record(
          {
            actorUserId,
            action: 'dead_letter.replay',
            entityType: 'event_dead_letter',
            entityId: id,
            payload: {
              topic: row.topic,
              source: row.source,
              eventId: consumerEventId(row),
              via,
              replayCount: Number(row.replay_count ?? 0) + 1,
              batch,
            },
          },
          client,
        );
        return updatedRow as DeadLetterRow;
      },
    );
    this.logger.log(
      `Dead letter ${id} replayed to ${preview.topic} by ${actorUserId}`,
    );
    return toSummary(updated);
  }

  private async clearGatewayMarker(row: DeadLetterRow): Promise<void> {
    const eventId = consumerEventId(row);
    if (!isParkedByGateway(row) || !eventId) return;
    await this.processedEvents.clearGatewayMarker(eventId);
  }

  private async republish(
    client: TxClient,
    row: DeadLetterRow,
    actorUserId: string,
    requireFailedOutbox: boolean,
  ): Promise<'outbox' | 'kafka'> {
    if (isReplayableViaOutbox(row)) {
      const reset = await this.outboxEvents.resetFailedToPending(
        client,
        row.event_id,
      );
      if (reset > 0) return 'outbox';
      if (requireFailedOutbox) throw notFailed();
    }
    if (!this.producer) {
      throw new ServiceUnavailableException('Kafka producer unavailable');
    }
    const value = replayValue(row.payload);
    const send = this.producer.send({
      topic: row.topic,
      messages: [
        {
          key: row.message_key ?? row.aggregate_id ?? null,
          value,
          headers: replayHeaders(row, actorUserId),
        },
      ],
    });
    try {
      await withTimeout(send, REPLAY_PUBLISH_TIMEOUT_MS, 'DLQ replay publish');
    } catch (error) {
      throw new ServiceUnavailableException(
        `Could not publish to ${row.topic}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    return 'kafka';
  }
}

/** 409 NOT_FAILED: another admin already retried this outbox event. */
function notFailed(): HttpException {
  return adminError(
    ConflictException,
    'NOT_FAILED',
    'Outbox event is not failed',
  );
}
