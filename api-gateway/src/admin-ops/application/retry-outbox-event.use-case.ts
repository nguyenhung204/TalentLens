import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  DeadLetterRepository,
  OutboxEventRepository,
  TransactionManager,
} from '../../database';
import { AdminAuditService } from '../admin-audit.service';
import { adminError } from '../admin-errors';
import { OUTBOX_SOURCE } from '../domain/dead-letter-rules';
import {
  AUDIT_ENTITY_OUTBOX,
  AUDIT_OUTBOX_RETRY,
  type OutboxRetryResult,
} from '../domain/outbox-rules';
import { ReplayDeadLetterUseCase } from './replay-dead-letter.use-case';

const NOT_FAILED_MESSAGE = 'Outbox event is not failed';

/**
 * `POST /admin/ops/outbox/:id/retry` (E5, flow 4.5). A failed row parked in
 * the DLQ is retried through `ReplayDeadLetterUseCase` (one path: outbox
 * reset + DLQ replayed + its audit). Otherwise the row is reset here with an
 * `outbox.retry` audit in the same transaction.
 */
@Injectable()
export class RetryOutboxEventUseCase {
  constructor(
    private readonly outboxEvents: OutboxEventRepository,
    private readonly deadLetters: DeadLetterRepository,
    private readonly replayDeadLetter: ReplayDeadLetterUseCase,
    private readonly tx: TransactionManager,
    private readonly audit: AdminAuditService,
  ) {}

  async execute(id: string, actorUserId: string): Promise<OutboxRetryResult> {
    const row = await this.outboxEvents.findAdminById(id);
    if (!row) throw new NotFoundException('Outbox event not found');
    if (row.status !== 'failed') {
      throw adminError(ConflictException, 'NOT_FAILED', NOT_FAILED_MESSAGE);
    }
    const open = await this.deadLetters.findOpenBySourceEvent(
      OUTBOX_SOURCE,
      id,
    );
    if (open) {
      await this.replayDeadLetter.execute(open.id, actorUserId, false, {
        requireFailedOutbox: true,
      });
      return { id, status: 'pending', via: 'dead_letter' };
    }
    await this.tx.execute(async (client) => {
      const reset = await this.outboxEvents.resetFailedToPending(client, id);
      if (reset === 0) {
        throw adminError(ConflictException, 'NOT_FAILED', NOT_FAILED_MESSAGE);
      }
      await this.audit.record(
        {
          actorUserId,
          action: AUDIT_OUTBOX_RETRY,
          entityType: AUDIT_ENTITY_OUTBOX,
          entityId: id,
          payload: {
            topic: row.topic,
            eventType: row.event_type,
            retryCountBefore: Number(row.retry_count ?? 0),
          },
        },
        client,
      );
    });
    return { id, status: 'pending', via: 'direct' };
  }
}
