/**
 * "More time to think" hold for the live interview (R4-I).
 *
 * A tiny module-level store (no React state, no global store churn): the room
 * button sets a hold for the CURRENT turn, and the endpointing silence timer
 * defers its no-answer / end-of-turn decision while the hold is active.
 * Holds are per turn — a new question never inherits an old hold.
 */
import { EXTRA_THINK_TIME_MS } from './timing';

interface ThinkHold {
  turnId: string;
  until: number;
}

let hold: ThinkHold | null = null;
const listeners = new Set<() => void>();

function notify(): void {
  listeners.forEach((fn) => fn());
}

/** Start (or extend) a hold of EXTRA_THINK_TIME_MS for `turnId`. */
export function requestExtraThinkTime(
  turnId: string,
  now: number = Date.now(),
  durationMs: number = EXTRA_THINK_TIME_MS,
): number {
  hold = { turnId, until: now + durationMs };
  notify();
  return hold.until;
}

/** Remaining hold for `turnId` in ms (0 when none / expired / other turn). */
export function thinkHoldRemainingMs(
  turnId: string | null | undefined,
  now: number = Date.now(),
): number {
  if (!hold || !turnId || hold.turnId !== turnId) return 0;
  return Math.max(0, hold.until - now);
}

export function clearThinkHold(): void {
  if (!hold) return;
  hold = null;
  notify();
}

export function subscribeThinkHold(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
