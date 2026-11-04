import { Injectable } from '@nestjs/common';
import { DeadLetterRepository } from '../../database';
import { toSummary } from '../dead-letter.policy';
import type { DeadLetterDetail } from '../dead-letter.types';
import { redactPayload, redactPii, redactString } from '../pii-redaction';
import { findDeadLetter } from './dead-letter-lookup';

/** One parked event with its payload/headers/key, PII redacted server-side. */
@Injectable()
export class GetDeadLetterUseCase {
  constructor(private readonly deadLetters: DeadLetterRepository) {}

  async execute(id: string): Promise<DeadLetterDetail> {
    const row = await findDeadLetter(this.deadLetters, id);
    return {
      ...toSummary(row),
      payload: redactPayload(row.payload),
      headers: redactPii(row.headers ?? {}) as Record<string, unknown>,
      messageKey: row.message_key ? redactString(row.message_key) : null,
      replayable: row.resolution !== 'discarded',
    };
  }
}
