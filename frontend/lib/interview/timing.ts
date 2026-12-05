/**
 * Endpointing / turn timing budget for the live interview loop.
 *
 * Centralized so the Dual-Timer relationship is visible in one place:
 *   server trailing_silence + POST_FINAL_GRACE_MS = END_TURN_SILENCE_MS.
 *
 * Pressure-free policy (R4-I): candidates get generous thinking pauses. The
 * silence ladder below MUST stay in sync with workflow-service
 * `route_policy.go` (SilenceNudgeIntervalSeconds / SilenceAdvanceAfterSeconds);
 * `TestSilenceLadderMatchesClientTiming` parses this file to enforce it.
 */

/**
 * No substantive speech yet — time to think / read the question. Each window
 * reports one `session:no_answer`; server tier 1 = gentle "take your time",
 * tier 2 = spoken hint "just say 'repeat the question'" (the candidate asks
 * by voice; there is no repeat button).
 */
export const NO_SPEECH_SILENCE_MS = 15_000;

/** Total silence before the server moves on (gently) to the next question. */
export const SILENCE_ADVANCE_TOTAL_MS = 45_000;

/**
 * Default end-of-speech silence before the turn may close (was 4 s — too
 * tight for people who pause to think mid-answer).
 */
export const END_TURN_SILENCE_MS = 6_000;

/**
 * Extended end-of-speech silence when the last words look unfinished
 * (trailing connective / filler, dangling comma) or the answer is still short.
 */
export const END_TURN_SILENCE_EXTENDED_MS = 9_000;

/** An answer shorter than this many words is "still short" → extended wait. */
export const SHORT_ANSWER_WORDS = 12;

/**
 * Spoken "give me a moment" hold: pause silence counting for this long.
 * Must equal workflow-service `VoiceHoldSeconds` (checked by a Go test).
 */
export const EXTRA_THINK_TIME_MS = 30_000;

/**
 * Trailing words that signal the candidate has not finished the sentence
 * (Vietnamese + English connectives and fillers).
 */
export const UNFINISHED_TRAILING_WORDS: readonly string[] = [
  // Vietnamese
  'và', 'thì', 'là', 'mà', 'nhưng', 'hoặc', 'hay', 'vì', 'nên', 'để', 'của',
  'với', 'cho', 'khi', 'nếu', 'như', 'rồi', 'ừm', 'ờ', 'à', 'ừ', 'kiểu', 'tức là',
  // English
  'and', 'but', 'or', 'so', 'because', 'then', 'which', 'that', 'the', 'a', 'to',
  'of', 'with', 'for', 'if', 'when', 'like', 'um', 'uh', 'erm', 'hmm',
];

/**
 * End-of-speech silence for the text heard so far: extended when the answer
 * looks unfinished or is still short, otherwise the default.
 */
export function resolveEndTurnSilenceMs(text: string): number {
  const trimmed = (text ?? '').trim();
  if (!trimmed) return END_TURN_SILENCE_EXTENDED_MS;
  if (/[,;:\-–—…]$/.test(trimmed) || trimmed.endsWith('...')) {
    return END_TURN_SILENCE_EXTENDED_MS;
  }
  const normalized = trimmed
    .toLocaleLowerCase('vi')
    .replace(/[.!?。"'”’)\]]+$/u, '')
    .trim();
  const words = normalized.split(/\s+/u).filter(Boolean);
  if (words.length < SHORT_ANSWER_WORDS) return END_TURN_SILENCE_EXTENDED_MS;
  const last = words[words.length - 1] ?? '';
  const lastTwo = words.slice(-2).join(' ');
  if (
    UNFINISHED_TRAILING_WORDS.includes(last) ||
    UNFINISHED_TRAILING_WORDS.includes(lastTwo)
  ) {
    return END_TURN_SILENCE_EXTENDED_MS;
  }
  return END_TURN_SILENCE_MS;
}

/**
 * After transcript:final (server already waited ~1.5s), wait only this grace
 * before commit — do NOT re-arm the full END_TURN_SILENCE_MS. The server
 * already performed the trailing-silence endpointing; avoid double-waiting.
 */
export const SHORT_POST_FINAL_GRACE_MS = 1_500;
export const OPEN_ENDED_POST_FINAL_GRACE_MS = 2_500;
/** Backward-compatible alias used by older imports/tests. */
export const POST_FINAL_GRACE_MS = SHORT_POST_FINAL_GRACE_MS;

/** Hard cap per turn: commit buffer even without end-turn silence. */
export const MAX_TURN_LISTEN_MS = 180_000;

/**
 * Tiered-silence client cap: how many `session:no_answer` signals the client
 * may emit for one MAIN question before it stops re-firing.
 *
 * The SERVER owns the escalation ladder (nudge #1 → softer nudge #2 →
 * auto-advance), keyed on its encourage count. The client just needs to keep
 * reporting continued silence on each ~NO_SPEECH_SILENCE_MS window so the ladder
 * can progress. 3 = SILENCE_ADVANCE_TOTAL_MS / NO_SPEECH_SILENCE_MS (two nudges +
 * the advance turn); it is also a safety ceiling so a broken/slow server can
 * never make the client spam no_answer forever.
 */
export const MAX_NO_ANSWER_PER_QUESTION = 3;

/**
 * "Finish answer": how long the button waits for the final transcript of a
 * still-unfinalised partial before falling back to the (non-junk) partial.
 * Basis: in session 88fb720c the real final landed 2.3 s after the click, and
 * the server's trailing silence is 1.5 s (SERVER_TRAILING_SILENCE_MS).
 */
export const FINISH_SETTLE_MS = 3_000;

/** How long the "no answer heard yet" notice stays next to the button. */
export const FINISH_NOTICE_MS = 4_000;

/**
 * `session:resume_ready` is acked by the gateway; without an ack the client
 * sends it again, up to this many times in total, this far apart. A reconnect
 * while still unacked sends it once more.
 */
export const RESUME_READY_MAX_ATTEMPTS = 3;
export const RESUME_READY_RETRY_MS = 2_000;

/** Unlock processing if the AI never returns audio/question. */
export const PROCESSING_SAFETY_MS = 45_000;
