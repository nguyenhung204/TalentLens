/**
 * "Give me a moment" hold for the live interview.
 *
 * The candidate asks BY VOICE ("cho tôi suy nghĩ chút", "let me think"); the
 * workflow answers with a short warm reply on a `<question>-hold-N` turn and
 * pauses its silence ladder. When that turn arrives the room sets a hold here
 * so the endpointing silence timer defers its no-answer decision too.
 * A tiny module-level store (no React state, no global store churn); holds
 * are per turn — a new question never inherits an old hold.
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

const VOICE_INTENT_TURN_RE = /-(repeat|hold)-\d+$/;

/**
 * Which spoken request a workflow turn answers, from its question id
 * (`q-1-repeat-2`, `q-1-hold-1`); null for any other turn.
 */
export function voiceIntentTurnKind(
  questionId: string | null | undefined,
): 'repeat' | 'hold' | null {
  const match = VOICE_INTENT_TURN_RE.exec((questionId ?? '').trim());
  return match ? (match[1] as 'repeat' | 'hold') : null;
}
