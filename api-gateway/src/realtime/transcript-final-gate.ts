/**
 * Quality-gate a final STT transcript: drop noise/empty, coalesce weak
 * short finals, otherwise merge any pending coalesce buffer and submit.
 *
 * Meatiness is evaluated on the *merged* buffer so consecutive short
 * finals can flush once their combination is substantive.
 */
import { Logger } from '@nestjs/common';

/** STT snippets that should never become candidate answers. */
export const STT_NOISE_RE =
  /^(\.|-|thank you\.?|thanks\.?|\*sad music\*|a|yes|no)$/i;

export type TranscriptFinalEvaluation = {
  shouldSubmit: boolean;
  cleanText: string;
  reason?: string;
};

/** Minimum words before a punctuated final may flush (unless acronym path). */
const MEATY_WORD_MIN = 6;
/** Character floor aligned with frontend `isSubstantiveAnswer`. */
const MEATY_CHAR_MIN = 50;

const ACRONYM_TOKEN_RE = /^[A-Za-z]{2,6}[+#]?$/;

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
  if (STT_NOISE_RE.test(clean) || clean.length < 3) {
    logger?.warn(
      `[QualityGate] Suppressed STT noise: "${clean}" (session=${sessionId})`,
    );
    return { shouldSubmit: false, cleanText: '', reason: 'noise' };
  }
  const words = clean.split(/\s+/).filter(Boolean);
  const currentBuffer = coalesceBySession.get(sessionId) ?? '';
  const merged = `${currentBuffer} ${clean}`.trim();
  const mergedWords = merged.split(/\s+/).filter(Boolean);

  // Short tech acronyms / hotword-like tokens (EPR, ERP, SQL) should submit
  // immediately — coalescing them swallows valid one-word answers.
  if (isAcronymOnly(words)) {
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
