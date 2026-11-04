import { BadRequestException, Injectable } from '@nestjs/common';
import type { BatchReplayResult } from '../dead-letter.types';
import { MAX_BATCH_REPLAY, uniqueIds } from '../domain/dead-letter-rules';
import { assertUuid } from './dead-letter-lookup';
import { ReplayDeadLetterUseCase } from './replay-dead-letter.use-case';

/** Replay up to 100 ids, one after another, reporting a result per id. */
@Injectable()
export class ReplayDeadLettersBatchUseCase {
  constructor(private readonly replay: ReplayDeadLetterUseCase) {}

  async execute(
    ids: unknown,
    actorUserId: string,
  ): Promise<BatchReplayResult[]> {
    if (!Array.isArray(ids) || ids.length === 0) {
      throw new BadRequestException('ids must be a non-empty array');
    }
    const unique = uniqueIds(ids);
    if (unique.length > MAX_BATCH_REPLAY) {
      throw new BadRequestException(
        `At most ${MAX_BATCH_REPLAY} ids per batch`,
      );
    }
    unique.forEach(assertUuid);
    // Sequential on purpose: keeps the broker/DB load of one click bounded
    // and preserves the operator's order within a partition.
    const results: BatchReplayResult[] = [];
    for (const id of unique) {
      try {
        await this.replay.execute(id, actorUserId, true);
        results.push({ id, ok: true });
      } catch (error) {
        results.push({
          id,
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    return results;
  }
}
