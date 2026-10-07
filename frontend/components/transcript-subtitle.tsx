'use client';

import { memo } from 'react';
import { useI18n } from '@/lib/i18n';
import { useInterviewSessionStore } from '@/stores/interview-session-store';

interface TranscriptSubtitleProps {
  partialTranscript: string;
  lastFinal?: string;
  /** After commit — fade candidate text and show thinking ellipsis. */
  thinking?: boolean;
  /** When listening with empty draft — show a ready prompt. */
  listening?: boolean;
}

/**
 * Jarvis-style subtitle strip — only the latest lines, centered below AI orb.
 * Hard-capped so Whisper hallucinations cannot overflow the interview stage.
 */
export function TranscriptSubtitle({
  partialTranscript,
  lastFinal,
  thinking = false,
  listening = false,
}: TranscriptSubtitleProps) {
  const { t } = useI18n();
  const raw = partialTranscript || lastFinal || '';
  const display = raw.length > 220 ? `…${raw.slice(-220)}` : raw;

  if (thinking) {
    return (
      <div
        className="mx-auto max-h-28 max-w-xl overflow-hidden px-6 text-center"
        role="status"
        aria-live="polite"
      >
        {display ? (
          <p className="line-clamp-3 text-sm leading-relaxed text-foreground/50">{display}</p>
        ) : null}
        <p className="mt-1 text-sm tracking-widest text-muted" aria-hidden="true">
          <span className="inline-block animate-pulse">…</span>
        </p>
      </div>
    );
  }

  if (!display && listening) {
    return (
      <div
        className="mx-auto max-w-xl px-6 text-center"
        role="status"
        aria-live="polite"
      >
        <p className="text-sm italic text-muted">{t('room.speakPrompt')}</p>
      </div>
    );
  }

  if (!display) return null;

  return (
    <div
      className="mx-auto max-h-24 max-w-xl overflow-hidden px-6 text-center"
      role="log"
      aria-live="polite"
      aria-atomic="true"
    >
      <p
        className={`line-clamp-3 text-sm leading-relaxed ${
          partialTranscript ? 'italic text-muted' : 'text-foreground'
        }`}
      >
        {display}
      </p>
    </div>
  );
}

interface LiveTranscriptSubtitleProps {
  thinking?: boolean;
  listening?: boolean;
}

/**
 * Store-connected subtitle. STT partials arrive several times per second; by
 * subscribing here (narrow selectors) only this strip re-renders, not the
 * whole interview room.
 */
export const LiveTranscriptSubtitle = memo(function LiveTranscriptSubtitle({
  thinking = false,
  listening = false,
}: LiveTranscriptSubtitleProps) {
  const partialTranscript = useInterviewSessionStore((s) => s.partialTranscript);
  const lastFinal = useInterviewSessionStore((s) =>
    s.transcriptHistory.length > 0
      ? s.transcriptHistory[s.transcriptHistory.length - 1].text
      : undefined,
  );
  return (
    <TranscriptSubtitle
      partialTranscript={partialTranscript}
      lastFinal={lastFinal}
      thinking={thinking}
      listening={listening}
    />
  );
});
