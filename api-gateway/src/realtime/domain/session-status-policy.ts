/** Session states in which a no_answer signal must not advance the workflow. */
const NO_ANSWER_IGNORED_STATUSES = new Set([
  'paused',
  'forfeited',
  'completed',
  'awaiting_media',
  'evaluating',
  'system_failed',
]);

export function isNoAnswerIgnoredStatus(status: string): boolean {
  return NO_ANSWER_IGNORED_STATUSES.has(status);
}

/** Statuses for which the room is over and the client must see `session:complete`. */
export function isFinishedStatus(status: string): boolean {
  return ['completed', 'awaiting_media', 'evaluating'].includes(status);
}

/** Statuses that refuse a join without emitting a terminal event. */
export function isHeldStatus(status: string): boolean {
  return ['forfeited', 'paused'].includes(status);
}
