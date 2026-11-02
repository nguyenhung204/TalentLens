/**
 * Quality-gate a final STT transcript: drop noise/empty, coalesce weak
 * short finals, otherwise merge any pending coalesce buffer and submit.
 *
 * Meatiness is evaluated on the *merged* buffer so consecutive short
 * finals can flush once their combination is substantive.
 */
import { Logger } from '@nestjs/common';
import { matchVoiceIntent } from './domain/voice-intent';

/**
 * STT snippets that should never become candidate answers: punctuation,
 * sound tags and Whisper's silence fillers. "yes"/"no" are NOT noise — they
 * are valid answers to closed questions (see SHORT_VALID_ANSWER_RE).
 */
export const STT_NOISE_RE =
  /^(?:[.\-…,!?\s]+|thank you\.?|thanks\.?|\*[^*]*\*|\[[^\]]*\]|a|uh|um|hmm|ờ|ừm|ừ m)$/iu;

/**
 * Complete short answers (closed questions, numbers). Submitted at once
 * instead of being coalesced or dropped by the length floor.
 */
export const SHORT_VALID_ANSWER_RE =
  /^(?:yes|yeah|yep|no|nope|ok|okay|sure|right|correct|có|không|dạ|vâng|dạ vâng|dạ có|dạ không|dạ rồi|rồi|chưa|đúng|đúng rồi|sai|được|ừ|ừ có|\d+(?:[.,]\d+)?|một|hai|ba|bốn|năm|sáu|bảy|tám|chín|mười)[.!?,]*$/iu;

/** True for a whole final that is a valid one/two-word answer. */
export function isShortValidAnswer(text: string): boolean {
  return SHORT_VALID_ANSWER_RE.test(text.normalize('NFC').trim());
}

function isNoiseFinal(clean: string): boolean {
  if (isShortValidAnswer(clean)) return false;
  return STT_NOISE_RE.test(clean) || clean.length < 3;
}

export type TranscriptFinalEvaluation = {
  shouldSubmit: boolean;
  cleanText: string;
  reason?: string;
};

export type ProvisionalTranscriptEvidence = {
  latestPartial: string;
  stablePartial: string;
  lastPartialChangedAt: number;
  observations: number;
  stableObservations: number;
};

export type ConversationalContext = {
  text: string;
  source: 'partial_fallback';
  confidence: number;
  ageMs: number;
};

/** Minimum words before a punctuated final may flush (unless acronym path). */
const MEATY_WORD_MIN = 6;
/** Character floor aligned with frontend `isSubstantiveAnswer`. */
const MEATY_CHAR_MIN = 50;

const ACRONYM_TOKEN_RE = /^[A-Za-z]{2,6}[+#]?$/;

/** Limit provisional context so a stuck stream cannot leak old turns forward. */
const PROVISIONAL_CONTEXT_MAX_CHARS = 500;

function normalizeForOverlap(text: string): string {
  return text
    .toLocaleLowerCase()
    .replace(/[^\p{L}\p{N}+#]+/gu, ' ')
    .trim();
}

function normalizedTokens(text: string): string[] {
  return normalizeForOverlap(text).split(/\s+/).filter(Boolean);
}

function suffixPrefixOverlap(previous: string, incoming: string): number {
  const before = normalizedTokens(previous);
  const next = normalizedTokens(incoming);
  const max = Math.min(before.length, next.length);
  for (let size = max; size > 0; size -= 1) {
    if (before.slice(-size).join(' ') === next.slice(0, size).join(' ')) {
      return size;
    }
  }
  return 0;
}

/** Merge rolling Whisper windows without duplicating their shared text. */
export function mergeTranscriptEvidence(
  previous: string,
  incoming: string,
): string {
  const before = previous.trim();
  const next = incoming.trim();
  if (!before) return next;
  if (!next) return before;
  const normalizedBefore = normalizeForOverlap(before);
  const normalizedNext = normalizeForOverlap(next);
  if (normalizedNext.includes(normalizedBefore)) return next;
  if (normalizedBefore.includes(normalizedNext)) return before;
  const overlap = suffixPrefixOverlap(before, next);
  if (!overlap) return `${before} ${next}`.trim();
  const incomingWords = next.split(/\s+/).filter(Boolean);
  return `${before} ${incomingWords.slice(overlap).join(' ')}`.trim();
}

/**
 * Keep the most informative live partial as a fallback for `session:no_answer`.
 * This is not a final transcript and is never emitted as one on its own; it
 * merely prevents the turn router from treating audible speech as silence when
 * the stricter final quality gate rejects the final window.
 */
export function rememberProvisionalTranscript(
  sessionId: string,
  transcript: string,
  evidenceBySession: Map<string, ProvisionalTranscriptEvidence>,
  now = Date.now(),
): void {
  const clean = (transcript || '').trim();
  if (!clean || isNoiseFinal(clean)) return;
  const previous = evidenceBySession.get(sessionId);
  const previousLatest = previous?.latestPartial ?? '';
  const merged = mergeTranscriptEvidence(previousLatest, clean).slice(
    -PROVISIONAL_CONTEXT_MAX_CHARS,
  );
  const overlap = suffixPrefixOverlap(previousLatest, clean);
  const unchanged =
    normalizeForOverlap(merged) === normalizeForOverlap(previousLatest);
  // Require a second STT observation with meaningful shared tokens before a
  // fragment can be used. This prevents an unfinished clause from masquerading
  // as a candidate claim when the final result is rejected.
  const hasStableEvidence = Boolean(previous) && (unchanged || overlap >= 3);
  evidenceBySession.set(sessionId, {
    latestPartial: merged,
    stablePartial: hasStableEvidence ? merged : (previous?.stablePartial ?? ''),
    lastPartialChangedAt: unchanged
      ? (previous?.lastPartialChangedAt ?? now)
      : now,
    observations: (previous?.observations ?? 0) + 1,
    stableObservations: hasStableEvidence
      ? (previous?.stableObservations ?? 0) + 1
      : (previous?.stableObservations ?? 0),
  });
}

/** Return cautious, non-scorable evidence for one conversational repair only. */
export function getStableConversationalContext(
  sessionId: string,
  evidenceBySession: Map<string, ProvisionalTranscriptEvidence>,
  clear = false,
  now = Date.now(),
): ConversationalContext | null {
  const evidence = evidenceBySession.get(sessionId);
  if (clear) evidenceBySession.delete(sessionId);
  const text = evidence?.stablePartial.trim() ?? '';
  if (!text || !evidence || evidence.stableObservations < 1) return null;
  const ageMs = Math.max(0, now - evidence.lastPartialChangedAt);
  const wordBonus = Math.min(0.2, normalizedTokens(text).length * 0.012);
  const observationBonus = Math.min(0.08, evidence.stableObservations * 0.04);
  const ageBonus = ageMs >= 650 ? 0.05 : 0;
  return {
    text,
    source: 'partial_fallback',
    confidence: Math.min(0.75, 0.42 + wordBonus + observationBonus + ageBonus),
    ageMs,
  };
}

function isAcronymOnly(words: string[]): boolean {
  return (
    words.length >= 1 &&
    words.length <= 3 &&
    words.every((w) => ACRONYM_TOKEN_RE.test(w.replace(/[.,!?]+$/, '')))
  );
}

/**
 * Quality-gate a final STT transcript: drop noise/empty, coalesce weak
 * short finals, otherwise merge any pending coalesce buffer and submit.
 */
export function evaluateTranscriptFinal(
  sessionId: string,
  transcript: string,
  coalesceBySession: Map<string, string>,
  logger?: Pick<Logger, 'warn' | 'debug'>,
): TranscriptFinalEvaluation {
  const clean = (transcript || '').trim();
  if (!clean) {
    return { shouldSubmit: false, cleanText: '', reason: 'empty' };
  }
  if (isNoiseFinal(clean)) {
    logger?.warn(
      `[QualityGate] Suppressed STT noise: "${clean}" (session=${sessionId})`,
    );
    return { shouldSubmit: false, cleanText: '', reason: 'noise' };
  }
  const words = clean.split(/\s+/).filter(Boolean);
  const currentBuffer = coalesceBySession.get(sessionId) ?? '';
  const merged = mergeTranscriptEvidence(currentBuffer, clean);
  const mergedWords = merged.split(/\s+/).filter(Boolean);

  // Short tech acronyms / hotword-like tokens (EPR, ERP, SQL) and complete
  // short answers ("yes", "không", "5") submit immediately — coalescing or
  // dropping them swallows valid answers to closed questions.
  if (isAcronymOnly(words) || isShortValidAnswer(clean)) {
    coalesceBySession.delete(sessionId);
    return { shouldSubmit: true, cleanText: merged };
  }

  // Spoken "nhắc lại câu hỏi" / "let me think" is short by nature: flush it
  // at once so the room can hand the turn to the workflow without waiting.
  if (matchVoiceIntent(merged).intent) {
    coalesceBySession.delete(sessionId);
    return { shouldSubmit: true, cleanText: merged };
  }

  // Coalesce short finals even with terminal punctuation — punctuation alone
  // must not flush (prevents early submit while candidate is still talking).
  // Evaluate meatiness on the *merged* text so stacked shorts can flush.
  const isMeaty =
    mergedWords.length >= MEATY_WORD_MIN || merged.length >= MEATY_CHAR_MIN;
  if (!isMeaty) {
    coalesceBySession.set(sessionId, merged);
    logger?.debug(
      `[QualityGate] Coalescing weak final (session=${sessionId}, words=${mergedWords.length})`,
    );
    return {
      shouldSubmit: false,
      cleanText: '',
      reason: 'coalesced_short_answer',
    };
  }
  coalesceBySession.delete(sessionId);
  return { shouldSubmit: true, cleanText: merged };
}
