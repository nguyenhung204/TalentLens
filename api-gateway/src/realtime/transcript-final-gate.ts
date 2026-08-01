import { Logger } from '@nestjs/common';

/** STT snippets that should never become candidate answers. */
export const STT_NOISE_RE =
  /^(\.|-|thank you\.|\*sad music\*|a|yes|no)$/i;

export type TranscriptFinalEvaluation = {
  shouldSubmit: boolean;
  cleanText: string;
  reason?: string;
};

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
  const hasTerminalPunctuation = /[.!?]$/.test(clean);
  const currentBuffer = coalesceBySession.get(sessionId) ?? '';
  if (words.length < 4 && !hasTerminalPunctuation) {
    const updated = `${currentBuffer} ${clean}`.trim();
    coalesceBySession.set(sessionId, updated);
    logger?.debug(
      `[QualityGate] Coalescing weak final (session=${sessionId}, words=${words.length})`,
    );
    return {
      shouldSubmit: false,
      cleanText: '',
      reason: 'coalesced_short_answer',
    };
  }
  const merged = `${currentBuffer} ${clean}`.trim();
  coalesceBySession.delete(sessionId);
  return { shouldSubmit: true, cleanText: merged };
}
