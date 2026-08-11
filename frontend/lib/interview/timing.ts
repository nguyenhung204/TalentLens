/**
 * Endpointing / turn timing budget for the live interview loop.
 *
 * Centralized so the Dual-Timer relationship is visible in one place:
 *   server trailing_silence + POST_FINAL_GRACE_MS = END_TURN_SILENCE_MS.
 */

/** No substantive speech yet — time to think / read the question. */
export const NO_SPEECH_SILENCE_MS = 15_000;

/**
 * Total end-of-speech budget until Thinking (Dual-Timer formula).
 * Server trailing_silence (0.9s) + open-ended grace (1.5s) = 2.4s max.
 */
export const END_TURN_SILENCE_MS = 2_400;

/**
 * After transcript:final (server already waited ~0.9s), wait only this grace
 * before commit — do NOT re-arm the full END_TURN_SILENCE_MS. The server
 * already performed the trailing-silence endpointing; avoid double-waiting.
 */
export const SHORT_POST_FINAL_GRACE_MS = 1_200;
export const OPEN_ENDED_POST_FINAL_GRACE_MS = 1_500;
/** Backward-compatible alias used by older imports/tests. */
export const POST_FINAL_GRACE_MS = SHORT_POST_FINAL_GRACE_MS;

/** Hard cap per turn: commit buffer even without end-turn silence. */
export const MAX_TURN_LISTEN_MS = 180_000;

/** Unlock processing if the AI never returns audio/question. */
export const PROCESSING_SAFETY_MS = 45_000;
