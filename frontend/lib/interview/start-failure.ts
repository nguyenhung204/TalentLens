import type { StartInterviewResult } from '@/features/interviews/types';

export const CAPACITY_FULL = 'CAPACITY_FULL';
const DEFAULT_CAPACITY_RETRY_SEC = 30;

export type StartFailure =
  | { kind: 'paused' }
  | { kind: 'capacity_full'; retryAfterSec: number }
  | { kind: 'system' }
  | { kind: 'terminal' }
  | { kind: 'unknown' };

/** Map a failed POST /start onto the room-gate reaction (order matters). */
export function classifyStartFailure(
  result: Extract<StartInterviewResult, { ok: false }>,
): StartFailure {
  const msg = result.message ?? '';
  if (result.status === 400 && /paused/i.test(msg)) return { kind: 'paused' };
  // Checked before the generic 503: a full host is a wait, not an outage.
  if (result.status === 503 && result.code === CAPACITY_FULL) {
    return {
      kind: 'capacity_full',
      retryAfterSec: result.retryAfterSec ?? DEFAULT_CAPACITY_RETRY_SEC,
    };
  }
  if (result.status === 503 || /unavailable|temporarily/i.test(msg)) {
    return { kind: 'system' };
  }
  if (result.status === 400 && /forfeited|completed/i.test(msg)) {
    return { kind: 'terminal' };
  }
  return { kind: 'unknown' };
}
