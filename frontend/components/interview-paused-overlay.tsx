'use client';

import { useI18n } from '@/lib/i18n';
import { ABANDONED_TIMEOUT_REASON, IDLE_REASON } from '@/lib/interview/forfeit-reason';

interface InterviewPausedOverlayProps {
  forfeited: boolean;
  attemptsRemaining: number;
  reasons: string[];
  onResume: () => void;
  onExit?: () => void;
  busy?: boolean;
}

export function InterviewPausedOverlay({
  forfeited,
  attemptsRemaining,
  reasons,
  onResume,
  onExit,
  busy,
}: InterviewPausedOverlayProps) {
  const { t } = useI18n();
  const abandoned = forfeited && reasons.includes(ABANDONED_TIMEOUT_REASON);
  // Idle disconnect is not a violation: no attempt is spent, one tap resumes.
  const idle = !forfeited && reasons.includes(IDLE_REASON);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-background/95 backdrop-blur-sm">
      <div className="mx-4 max-w-md rounded-lg border border-border bg-surface p-8 text-center shadow-lg">
        <h2 className="text-lg font-semibold text-foreground">
          {forfeited
            ? t('interview.forfeitedTitle')
            : idle
              ? t('interview.idleTitle')
              : t('interview.pausedTitle')}
        </h2>
        <p className="mt-2 text-sm text-muted">
          {abandoned
            ? t('interview.abandonedDetail')
            : idle
            ? t('interview.idleDetail')
            : forfeited
            ? t('interview.forfeitedDetail')
            : t('interview.pausedDetail').replace('{count}', String(attemptsRemaining))}
        </p>
        {reasons.length > 0 && !abandoned && !idle && (
          <ul className="mt-4 space-y-1 text-left text-xs text-muted">
            {reasons.map((r) => (
              <li key={r} className="rounded-md bg-foreground/5 px-2 py-1">
                {t(`interview.reason.${r}` as 'interview.reason.tab_hidden') || r}
              </li>
            ))}
          </ul>
        )}
        {!forfeited && (idle || attemptsRemaining > 0) && (
          <button
            type="button"
            onClick={onResume}
            disabled={busy}
            className="mt-6 w-full rounded-md bg-accent px-4 py-2.5 text-sm font-medium text-white hover:bg-accent-hover disabled:opacity-50"
          >
            {busy ? t('common.loading') : t('interview.resumeButton')}
          </button>
        )}
        {(forfeited || attemptsRemaining <= 0) && onExit && (
          <button
            type="button"
            onClick={onExit}
            className="mt-6 w-full rounded-md border border-border bg-surface px-4 py-2.5 text-sm font-medium text-foreground hover:bg-foreground/5"
          >
            {t('interview.exitButton')}
          </button>
        )}
      </div>
    </div>
  );
}
