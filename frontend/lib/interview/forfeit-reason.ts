/** Server reason for a session closed after the candidate left it idle. */
export const ABANDONED_TIMEOUT_REASON = 'abandoned_timeout';

/** Reasons to show for a forfeited session loaded from the checkpoint. */
export function forfeitReasons(session: { last_interrupt_reason?: string | null }): string[] {
  return session.last_interrupt_reason === ABANDONED_TIMEOUT_REASON ? [ABANDONED_TIMEOUT_REASON] : [];
}
