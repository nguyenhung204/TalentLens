import {
  BadRequestException,
  ConflictException,
  Injectable,
} from '@nestjs/common';
import { DeadLetterRepository, TransactionManager } from '../../database';
import { AdminAuditService } from '../admin-audit.service';
import { toSummary } from '../dead-letter.policy';
import type { DeadLetterRow, DeadLetterSummary } from '../dead-letter.types';
import {
  MAX_NOTE_LENGTH,
  MIN_NOTE_LENGTH,
  consumerEventId,
  isDiscarded,
  normalizeDiscardNote,
} from '../domain/dead-letter-rules';
import { assertUuid } from './dead-letter-lookup';
import { lockAndRun } from './locked-dead-letter';

/** Park an event for good with a mandatory note; lock -> mark -> audit in one tx. */
@Injectable()
export class DiscardDeadLetterUseCase {
  constructor(
    private readonly deadLetters: DeadLetterRepository,
    private readonly tx: TransactionManager,
    private readonly audit: AdminAuditService,
  ) {}

  async execute(
    id: string,
    actorUserId: string,
    note: unknown,
  ): Promise<DeadLetterSummary> {
    assertUuid(id);
    const trimmed = normalizeDiscardNote(note);
    if (trimmed === null) {
      throw new BadRequestException(
        `A note of ${MIN_NOTE_LENGTH}-${MAX_NOTE_LENGTH} characters is required to discard an event`,
      );
    }
    const updated = await lockAndRun(
      this.tx,
      this.deadLetters,
      id,
      async (client, row) => {
        if (isDiscarded(row)) {
          throw new ConflictException('Dead letter is already discarded');
        }
        const updatedRow = await this.deadLetters.markDiscarded(
          client,
          id,
          actorUserId,
          trimmed,
        );
        await this.audit.record(
          {
            actorUserId,
            action: 'dead_letter.discard',
            entityType: 'event_dead_letter',
            entityId: id,
            payload: {
              topic: row.topic,
              source: row.source,
              eventId: consumerEventId(row),
              note: trimmed,
            },
          },
          client,
        );
        return updatedRow as DeadLetterRow;
      },
    );
    return toSummary(updated);
  }
}
