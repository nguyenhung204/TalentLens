import { DiscardDeadLetterUseCase } from './discard-dead-letter.use-case';
import { GetDeadLetterUseCase } from './get-dead-letter.use-case';
import { ListDeadLettersUseCase } from './list-dead-letters.use-case';
import { ReplayDeadLetterUseCase } from './replay-dead-letter.use-case';
import { ReplayDeadLettersBatchUseCase } from './replay-dead-letters-batch.use-case';

/** Providers the `DeadLettersService` facade delegates to (registered by AdminOpsModule). */
export const DEAD_LETTER_USE_CASES = [
  ListDeadLettersUseCase,
  GetDeadLetterUseCase,
  ReplayDeadLetterUseCase,
  ReplayDeadLettersBatchUseCase,
  DiscardDeadLetterUseCase,
] as const;
