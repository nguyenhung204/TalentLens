import { Injectable } from '@nestjs/common';
import { DeadLetterRepository } from '../../database';
import { toSummary } from '../dead-letter.policy';
import type {
  DeadLetterListFilter,
  DeadLetterPage,
} from '../dead-letter.types';
import { clampPage, searchPattern } from '../domain/dead-letter-rules';

/** Paged, filtered list of parked events for the admin console. */
@Injectable()
export class ListDeadLettersUseCase {
  constructor(private readonly deadLetters: DeadLetterRepository) {}

  async execute(filter: DeadLetterListFilter): Promise<DeadLetterPage> {
    const { limit, offset } = clampPage(filter);
    const status = filter.status ?? 'open';
    const page = await this.deadLetters.list({
      status,
      topic: filter.topic,
      source: filter.source,
      searchPattern: searchPattern(filter.q),
      limit,
      offset,
    });
    return {
      items: page.rows.map(toSummary),
      total: page.total,
      limit,
      offset,
      topics: page.topics,
    };
  }
}
