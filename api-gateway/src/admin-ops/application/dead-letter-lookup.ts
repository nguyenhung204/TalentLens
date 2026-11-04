import { BadRequestException, NotFoundException } from '@nestjs/common';
import type { DeadLetterRepository } from '../../database';
import type { DeadLetterRow } from '../dead-letter.types';
import { isUuid } from '../domain/dead-letter-rules';

export function assertUuid(id: string): void {
  if (!isUuid(id)) throw new BadRequestException('Invalid dead letter id');
}

/** Loads the row (outside any tx) or throws the 404 the console expects. */
export async function findDeadLetter(
  deadLetters: DeadLetterRepository,
  id: string,
): Promise<DeadLetterRow> {
  assertUuid(id);
  const row = await deadLetters.findById(id);
  if (!row) throw new NotFoundException('Dead letter not found');
  return row;
}
