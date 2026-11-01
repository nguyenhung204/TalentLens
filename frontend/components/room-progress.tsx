'use client';

import { useEffect, useState } from 'react';
import { Clock } from '@phosphor-icons/react';
import type { TFunction } from '@/lib/i18n';

/** One interview is capped at 30 minutes (workflow DefaultSessionTimeout). */
export const INTERVIEW_LIMIT_MS = 30 * 60_000;
const WARN_BELOW_MS = 5 * 60_000;

function formatClock(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

interface RoomProgressProps {
  t: TFunction;
  questionIndex: number;
  totalQuestions: number | null;
  /** When this browser started the live interview; the clock is hidden when unknown. */
  startedAtMs: number | null;
}

/**
 * "Question 3/8" with a thin bar and the time left. Numbers and a clock, no
 * sentences: a candidate glances at it between answers.
 */
export function RoomProgress({ t, questionIndex, totalQuestions, startedAtMs }: RoomProgressProps) {
  const startMs = startedAtMs ?? NaN;
  const hasClock = Number.isFinite(startMs);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!hasClock) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [hasClock]);

  const remaining = hasClock ? INTERVIEW_LIMIT_MS - (now - startMs) : null;
  const pct =
    totalQuestions && questionIndex > 0
      ? Math.min(100, Math.round((questionIndex / totalQuestions) * 100))
      : 0;

  return (
    <div className="flex items-center gap-3 text-xs text-muted">
      <span className="font-medium text-foreground" aria-label={t('room.progressLabel')}>
        {totalQuestions && questionIndex > 0
          ? `${questionIndex}/${totalQuestions}`
          : t('room.question', { index: questionIndex })}
      </span>
      {totalQuestions ? (
        <span className="hidden h-1 w-20 overflow-hidden rounded-full bg-foreground/10 sm:block" aria-hidden>
          <span className="block h-full rounded-full bg-accent transition-all" style={{ width: `${pct}%` }} />
        </span>
      ) : null}
      {remaining != null && (
        <span
          className={`flex items-center gap-1 tabular-nums ${remaining < WARN_BELOW_MS ? 'font-medium text-warning' : ''}`}
          aria-label={t('room.timeLeftLabel')}
        >
          <Clock size={13} aria-hidden />
          {formatClock(remaining)}
        </span>
      )}
    </div>
  );
}
