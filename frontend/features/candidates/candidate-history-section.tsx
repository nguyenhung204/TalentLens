'use client';

import { Buildings, Clock, VideoCamera } from '@phosphor-icons/react';
import { useI18n } from '@/lib/i18n';
import { formatDateTime, formatDuration } from '@/lib/report-model';
import type { InterviewHistoryItem } from './types';

function statusBadgeClass(status: string): string {
  if (status === 'completed') return 'bg-success-subtle text-success border-success/30';
  if (['created', 'starting', 'interviewing', 'paused'].includes(status)) return 'bg-accent/10 text-accent border-accent/30';
  if (['awaiting_media', 'evaluating'].includes(status)) return 'bg-warning-subtle text-warning border-warning/30';
  return 'bg-surface-raised text-muted border-border';
}

function statusLabel(status: string, t: (key: string) => string): string {
  if (status === 'completed') return t('candidateHome.statusCompleted');
  if (['created', 'starting', 'interviewing', 'paused'].includes(status)) return t('candidateHome.statusInProgress');
  if (['awaiting_media', 'evaluating'].includes(status)) return t('candidateHome.statusProcessing');
  return t('candidateHome.statusUnavailable');
}

/** Tab 1: the candidate's interview history. */
export function CandidateHistorySection({
  history,
  loading,
  error,
}: {
  history: InterviewHistoryItem[];
  loading: boolean;
  error: boolean;
}) {
  const { t, locale } = useI18n();
  return (
    <section className="rounded-lg border border-border bg-surface shadow-xs">
      <div className="border-b border-border px-6 py-4">
        <h2 className="text-sm font-semibold text-foreground">
          {t('candidateHome.historyTitle')}
        </h2>
        <p className="mt-0.5 text-xs text-muted">
          {t('candidateHome.historyDescription')}
        </p>
      </div>

      {loading ? (
        <p className="px-6 py-12 text-center text-sm text-muted">
          {t('candidateHome.historyLoading')}
        </p>
      ) : error ? (
        <p className="px-6 py-12 text-center text-sm text-destructive">
          {t('candidateHome.historyError')}
        </p>
      ) : history.length === 0 ? (
        <div className="flex flex-col items-center justify-center px-6 py-14 text-center">
          <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-surface-raised text-muted">
            <VideoCamera size={24} aria-hidden="true" />
          </div>
          <p className="text-sm font-medium text-foreground">
            {t('candidateHome.historyEmpty')}
          </p>
          <p className="mt-1 max-w-sm text-xs text-muted">
            {t('candidateHome.intro')}
          </p>
        </div>
      ) : (
        <ul className="divide-y divide-border">
          {history.map((session) => (
            <li
              key={session.id}
              className="flex flex-col gap-3 px-6 py-4.5 sm:flex-row sm:items-center sm:justify-between hover:bg-surface-raised/40 transition-colors"
            >
              <div className="min-w-0 space-y-1">
                <p className="truncate text-sm font-semibold text-foreground">
                  {session.title}
                </p>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
                  <span className="inline-flex items-center gap-1.5 text-foreground/80 font-medium">
                    <Buildings size={14} className="text-accent shrink-0" aria-hidden="true" />
                    {session.company_name || 'TalentLens'}
                  </span>
                  <span>·</span>
                  <span>
                    {formatDateTime(session.completed_at ?? session.created_at, locale)}
                  </span>
                  {session.duration_seconds != null && session.duration_seconds > 0 && (
                    <>
                      <span>·</span>
                      <span>
                        {t('candidateHome.duration', {
                          duration: formatDuration(session.duration_seconds),
                        })}
                      </span>
                    </>
                  )}
                </div>
              </div>

              <div className="flex shrink-0 items-center">
                <span
                  className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium ${statusBadgeClass(
                    session.status,
                  )}`}
                >
                  <Clock size={13} aria-hidden="true" />
                  {statusLabel(session.status, t)}
                </span>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
