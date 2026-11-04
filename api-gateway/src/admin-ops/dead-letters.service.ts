import { Injectable } from '@nestjs/common';
import { DiscardDeadLetterUseCase } from './application/discard-dead-letter.use-case';
import { GetDeadLetterUseCase } from './application/get-dead-letter.use-case';
import { ListDeadLettersUseCase } from './application/list-dead-letters.use-case';
import { ReplayDeadLetterUseCase } from './application/replay-dead-letter.use-case';
import { ReplayDeadLettersBatchUseCase } from './application/replay-dead-letters-batch.use-case';
import { replayHeaders, replayValue, toSummary } from './dead-letter.policy';
import type {
  BatchReplayResult,
  DeadLetterDetail,
  DeadLetterListFilter,
  DeadLetterPage,
  DeadLetterSummary,
} from './dead-letter.types';

export { replayHeaders, replayValue, toSummary };

/**
 * Operator triage of parked events (`event_dead_letters`): list, inspect
 * (PII redacted server-side), replay to the original topic, or discard with a
 * mandatory note. Every mutation writes `audit_logs`.
 *
 * Facade kept for the controller: every method delegates to one use-case in
 * `application/`. Replay paths, locking and error messages live there.
 */
@Injectable()
export class DeadLettersService {
  constructor(
    private readonly listDeadLetters: ListDeadLettersUseCase,
    private readonly getDeadLetter: GetDeadLetterUseCase,
    private readonly replayDeadLetter: ReplayDeadLetterUseCase,
    private readonly replayDeadLettersBatch: ReplayDeadLettersBatchUseCase,
    private readonly discardDeadLetter: DiscardDeadLetterUseCase,
  ) {}

  list(filter: DeadLetterListFilter): Promise<DeadLetterPage> {
    return this.listDeadLetters.execute(filter);
  }

  detail(id: string): Promise<DeadLetterDetail> {
    return this.getDeadLetter.execute(id);
  }

  replay(
    id: string,
    actorUserId: string,
    batch = false,
  ): Promise<DeadLetterSummary> {
    return this.replayDeadLetter.execute(id, actorUserId, batch);
  }

  discard(
    id: string,
    actorUserId: string,
    note: unknown,
  ): Promise<DeadLetterSummary> {
    return this.discardDeadLetter.execute(id, actorUserId, note);
  }

  replayBatch(ids: unknown, actorUserId: string): Promise<BatchReplayResult[]> {
    return this.replayDeadLettersBatch.execute(ids, actorUserId);
  }
}
