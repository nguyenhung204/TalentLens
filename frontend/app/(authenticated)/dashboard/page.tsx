'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { useHistoryStore } from '@/stores/history-store';
import { useI18n } from '@/lib/i18n';
import { CaretLeft, CaretRight } from '@phosphor-icons/react';

function formatDate(dateStr: string | null): string {
  if (!dateStr) return '—';
  return new Date(dateStr).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

function formatScore(score: number | null): string {
  if (score === null || score === undefined) return '—';
  return `${Math.round(score)}%`;
}

function StatusBadge({ status }: { status: string }) {
  const styles: Record<string, string> = {
    completed: 'bg-success/10 text-success border border-success/20',
    in_progress: 'bg-accent-subtle text-accent border border-accent/20',
    active: 'bg-accent-subtle text-accent border border-accent/20',
    failed: 'bg-destructive/10 text-destructive border border-destructive/20',
    cancelled: 'bg-destructive/10 text-destructive border border-destructive/20',
  };
  const style = styles[status] ?? 'bg-surface-raised text-muted border border-border';

  return (
    <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium ${style}`}>
      {status.replace('_', ' ')}
    </span>
  );
}

function LoadingSkeleton() {
  return (
    <div className="space-y-2" aria-hidden="true">
      {Array.from({ length: 5 }).map((_, i) => (
        <div key={i} className="rounded-lg border border-border bg-surface p-4">
          <div className="flex items-center justify-between gap-4">
            <div className="space-y-2 flex-1">
              <div className="h-4 w-48 animate-pulse rounded bg-surface-raised" />
              <div className="h-3 w-32 animate-pulse rounded bg-surface-raised" />
            </div>
            <div className="h-5 w-16 animate-pulse rounded-full bg-surface-raised" />
          </div>
        </div>
      ))}
    </div>
  );
}

export default function DashboardPage() {
  const { t } = useI18n();
  const router = useRouter();
  const { sessions, pagination, isLoading, error, fetchHistory } = useHistoryStore();

  useEffect(() => { fetchHistory(1, 10); }, [fetchHistory]);

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <h1 className="text-lg font-semibold text-foreground">{t('history.title')}</h1>

      {error && (
        <div role="alert" className="rounded-md border border-destructive/20 bg-destructive/5 p-3 text-sm text-destructive">
          {error}
        </div>
      )}

      {isLoading && <LoadingSkeleton />}

      {!isLoading && !error && sessions.length === 0 && (
        <div className="rounded-lg border border-border bg-surface p-10 text-center">
          <p className="text-sm text-muted">{t('history.noSessions')}</p>
        </div>
      )}

      {!isLoading && sessions.length > 0 && (
        <div className="overflow-hidden rounded-lg border border-border bg-surface">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-border bg-surface-raised">
                <th className="px-4 py-3 text-left text-xs font-medium uppercase tracking-wide text-muted">Session</th>
                <th className="px-4 py-3 text-left text-xs font-medium uppercase tracking-wide text-muted">Date</th>
                <th className="px-4 py-3 text-right text-xs font-medium uppercase tracking-wide text-muted">Score</th>
                <th className="px-4 py-3 text-right text-xs font-medium uppercase tracking-wide text-muted">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border-subtle">
              {sessions.map((session) => (
                <tr
                  key={session.id}
                  onClick={() => router.push(`/dashboard/${session.id}`)}
                  className="cursor-pointer transition-colors hover:bg-surface-raised"
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') router.push(`/dashboard/${session.id}`); }}
                >
                  <td className="px-4 py-3 font-medium text-foreground">
                    {session.job_description_id ? `Job ${session.job_description_id.slice(0, 8)}…` : 'Interview Session'}
                  </td>
                  <td className="px-4 py-3 text-muted">{formatDate(session.started_at || session.created_at)}</td>
                  <td className="px-4 py-3 text-right font-medium tabular-nums text-foreground">{formatScore(session.overall_score)}</td>
                  <td className="px-4 py-3 text-right"><StatusBadge status={session.status} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {!isLoading && pagination.totalPages > 1 && (
        <nav aria-label="Pagination" className="flex items-center justify-center gap-1 pt-4">
          <button
            onClick={() => fetchHistory(pagination.page - 1, pagination.pageSize)}
            disabled={pagination.page === 1}
            aria-label={t('common.previous')}
            className="inline-flex items-center gap-1 rounded-md border border-border bg-surface px-3 py-1.5 text-[13px] text-foreground transition-colors hover:bg-surface-raised disabled:opacity-40 disabled:cursor-not-allowed"
          >
            <CaretLeft size={14} aria-hidden="true" />
            Previous
          </button>
          <span className="px-3 text-[13px] text-muted tabular-nums">
            {pagination.page} / {pagination.totalPages}
          </span>
          <button
            onClick={() => fetchHistory(pagination.page + 1, pagination.pageSize)}
            disabled={pagination.page === pagination.totalPages}
            aria-label={t('common.next')}
            className="inline-flex items-center gap-1 rounded-md border border-border bg-surface px-3 py-1.5 text-[13px] text-foreground transition-colors hover:bg-surface-raised disabled:opacity-40 disabled:cursor-not-allowed"
          >
            Next
            <CaretRight size={14} aria-hidden="true" />
          </button>
        </nav>
      )}
    </div>
  );
}
