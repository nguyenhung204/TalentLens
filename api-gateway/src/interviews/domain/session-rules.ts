/**
 * Pure interview-session rules. No framework, I/O or persistence imports:
 * use-cases decide *what happens*, this module decides *what is allowed*.
 */

/** Statuses in which a candidate may no longer submit an answer. */
const ANSWER_BLOCKED_STATUSES: readonly string[] = [
  'completed',
  'forfeited',
  'paused',
  'awaiting_media',
  'evaluating',
  'system_failed',
];

/** Statuses from which a fresh /start may begin. system_failed is retryable. */
const START_ALLOWED_STATUSES: readonly string[] = ['created', 'system_failed'];

/** Statuses where /end has nothing left to do. */
const END_NOOP_STATUSES: readonly string[] = [
  'completed',
  'forfeited',
  'evaluating',
  'system_failed',
];

export const isAnswerSubmissionBlocked = (status: string): boolean =>
  ANSWER_BLOCKED_STATUSES.includes(status);

export const canBeginStart = (status: string): boolean =>
  START_ALLOWED_STATUSES.includes(status);

export const isEndNoop = (status: string): boolean =>
  END_NOOP_STATUSES.includes(status);
