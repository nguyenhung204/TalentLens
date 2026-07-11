'use client';

import { useEffect, useRef } from 'react';
import type { TranscriptEntry } from '@/types/session';

interface TranscriptPanelProps {
  transcriptHistory: TranscriptEntry[];
  partialTranscript: string;
}

export function TranscriptPanel({ transcriptHistory, partialTranscript }: TranscriptPanelProps) {
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    scrollRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [transcriptHistory, partialTranscript]);

  return (
    <section className="flex flex-col overflow-hidden">
      <h2 className="mb-3 shrink-0 text-xs font-medium uppercase tracking-wide text-muted">
        Transcript
      </h2>

      <div className="flex-1 overflow-y-auto" role="log" aria-label="Transcript history">
        <div className="space-y-2">
          {transcriptHistory.map((entry, i) => (
            <p key={i} className="text-sm leading-relaxed text-foreground">
              {entry.text}
            </p>
          ))}

          {partialTranscript && (
            <p
              className="text-sm italic leading-relaxed text-muted"
              aria-live="polite"
              aria-atomic="true"
            >
              {partialTranscript}
            </p>
          )}

          {transcriptHistory.length === 0 && !partialTranscript && (
            <p className="text-sm text-muted">
              Your speech will be transcribed here in real time...
            </p>
          )}

          <div ref={scrollRef} aria-hidden="true" />
        </div>
      </div>
    </section>
  );
}
