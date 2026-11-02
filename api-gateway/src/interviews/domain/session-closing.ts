import { SESSION_CLOSING_TEXT } from '../closing-phrase';

export interface SessionClosingPlan {
  language: 'vi' | 'en';
  text: string;
  fallbackTtlMs: number;
}

const MIN_TTS_DURATION_MS = 2500;
const TTS_MS_PER_WORD = 420;
const TTS_FALLBACK_GRACE_MS = 3000;

/** Closing line plus how long the client should wait before giving up on TTS. */
export function planSessionClosing(
  languagePreference: string | null | undefined,
): SessionClosingPlan {
  const language = languagePreference === 'vi' ? 'vi' : 'en';
  const text = SESSION_CLOSING_TEXT[language];
  const words = text.split(/\s+/).filter(Boolean).length;
  const estimatedTtsDurationMs = Math.max(
    MIN_TTS_DURATION_MS,
    words * TTS_MS_PER_WORD,
  );
  return {
    language,
    text,
    fallbackTtlMs: estimatedTtsDurationMs + TTS_FALLBACK_GRACE_MS,
  };
}
