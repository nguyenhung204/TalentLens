import { ConflictException, NotFoundException } from '@nestjs/common';
import type { DeadLetterRepository, TransactionManager } from '../../database';
import type { TxClient } from '../tx-client';
import type { DeadLetterRow } from '../dead-letter.types';

/** Postgres `lock_not_available` (FOR UPDATE NOWAIT lost the race). */
export const PG_LOCK_NOT_AVAILABLE = '55P03';

/**
 * Runs `work` inside one transaction whose FIRST statement is the
 * `FOR UPDATE NOWAIT` row lock. Everything an operator action does (Kafka
 * republish / outbox re-arm, mark, audit) happens inside this tx; losing the
 * lock race maps to 409 with the message the console expects.
 */
export async function lockAndRun<T>(
  tx: TransactionManager,
  deadLetters: DeadLetterRepository,
  id: string,
  work: (client: TxClient, row: DeadLetterRow) => Promise<T>,
): Promise<T> {
  try {
    return await tx.execute(async (client) => {
      const row = await deadLetters.lockByIdNoWait(client, id);
      if (!row) throw new NotFoundException('Dead letter not found');
      return work(client, row);
    });
  } catch (error) {
    if ((error as { code?: unknown })?.code === PG_LOCK_NOT_AVAILABLE) {
      throw new ConflictException('Another operator is handling this event');
    }
    throw error;
  }
}
