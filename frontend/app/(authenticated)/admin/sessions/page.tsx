'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { Select } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { confirmModal } from '@/components/confirm-dialog';
import { showToast } from '@/components/toast-stack';
import { ErrorBanner, PageHeader, enumLabel, formatDateTime } from '@/components/admin/admin-ui';
import { listProblemSessions, reEvaluateSession, retrySessionStep } from '@/features/admin/api';
import {
  PROBLEM_SESSION_STATUSES,
  type ProblemSession,
  type ProblemSessionPage,
  type SessionRetryStep,
} from '@/features/admin/types';
import { ApiRequestError } from '@/lib/api-client';
import { useI18n } from '@/lib/i18n';

const PAGE_SIZE = 20;

export default function AdminSessionsPage() {
  const { t, locale } = useI18n();
  const [status, setStatus] = useState('');
  const [result, setResult] = useState<ProblemSessionPage | null>(null);
  const [pageIndex, setPageIndex] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  // State is written only in promise callbacks, never synchronously in the
  // mount effect (react-hooks/set-state-in-effect).
  const load = useCallback(
    () =>
      listProblemSessions(status || undefined).then(
        (next) => {
          setResult(next);
          setError(null);
          setPageIndex((index) =>
            Math.min(index, Math.max(0, Math.ceil(next.items.length / PAGE_SIZE) - 1)),
          );
        },
        (e: unknown) => setError(e instanceof Error ? e.message : t('admin.sessions.loadError')),
      ),
    [status, t],
  );

  useEffect(() => {
    void load();
  }, [load]);

  const items = result?.items ?? null;
  const total = items?.length ?? 0;
  const offset = pageIndex * PAGE_SIZE;
  const pageItems = (items ?? []).slice(offset, offset + PAGE_SIZE);

  async function retry(session: ProblemSession, step: SessionRetryStep) {
    const ok = await confirmModal({
      title: t(`admin.sessions.confirm.${step}`),
      description: t('admin.sessions.confirmBody'),
      confirmText: t('admin.sessions.retry'),
      cancelText: t('admin.common.cancel'),
      variant: 'primary',
    });
    if (!ok) return;
    setBusy(`${session.sessionId}:${step}`);
    try {
      await retrySessionStep(session.sessionId, step);
      showToast(t('admin.sessions.retried'), 'success');
      await load();
    } catch (e) {
      showToast(e instanceof Error ? e.message : t('admin.sessions.actionError'), 'error');
    } finally {
      setBusy(null);
    }
  }

  async function reEvaluate(session: ProblemSession) {
    const ok = await confirmModal({
      title: t('admin.sessions.confirm.reEvaluate'),
      description: t('admin.sessions.confirmReEvaluateBody'),
      confirmText: t('admin.sessions.reEvaluate'),
      cancelText: t('admin.common.cancel'),
      variant: 'primary',
    });
    if (!ok) return;
    setBusy(`${session.sessionId}:evaluate`);
    try {
      await reEvaluateSession(session.sessionId);
      showToast(t('admin.sessions.reEvaluateStarted'), 'success');
      await load();
    } catch (e) {
      const running = e instanceof ApiRequestError && e.status === 409;
      showToast(
        running ? t('admin.sessions.reEvaluateRunning') : e instanceof Error ? e.message : t('admin.sessions.actionError'),
        running ? 'info' : 'error',
      );
    } finally {
      setBusy(null);
    }
  }

  return (
    <div>
      <PageHeader
        title={t('admin.sessions.title')}
        subtitle={t('admin.sessions.subtitle')}
        actions={
          <Button size="sm" variant="secondary" onClick={() => void load()}>
            {t('admin.common.refresh')}
          </Button>
        }
      />
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <label htmlFor="sessions-status" className="text-[12px] font-medium text-muted">
          {t('admin.sessions.filterStatus')}
        </label>
        <Select
          id="sessions-status"
          value={status}
          className="w-auto min-w-48"
          onChange={(e) => {
            setStatus(e.target.value);
            setResult(null);
            setPageIndex(0);
          }}
        >
          <option value="">{t('admin.sessions.allStatuses')}</option>
          {PROBLEM_SESSION_STATUSES.map((value) => (
            <option key={value} value={value}>
              {enumLabel(t, 'admin.sessions.statusValue', value)}
            </option>
          ))}
        </Select>
      </div>
      {error && <ErrorBanner message={error} onRetry={() => void load()} />}
      {result?.capped && (
        <p role="status" className="mb-3 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-[12px] text-amber-800 dark:border-amber-800/40 dark:bg-amber-900/20 dark:text-amber-300">
          {t('admin.sessions.capped', { limit: result.limit })}
        </p>
      )}
      {items === null && !error ? (
        <Card className="space-y-3">{[1, 2, 3].map((i) => <Skeleton key={i} className="h-10 w-full" />)}</Card>
      ) : items && items.length === 0 ? (
        <EmptyState title={t('admin.sessions.empty')} description={t('admin.sessions.emptyHint')} />
      ) : (
        <div className="space-y-3">
          {pageItems.map((s) => {
            const has = (issue: string) => s.issues.includes(issue as ProblemSession['issues'][number]);
            return (
              <Card key={s.sessionId} className="space-y-3">
                <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                  <div className="min-w-0">
                    <p className="font-medium text-foreground">
                      {s.candidateName ?? t('admin.sessions.unknownCandidate')}
                      {s.campaignTitle && <span className="text-muted"> · {s.campaignTitle}</span>}
                    </p>
                    <p className="mt-0.5 text-[12px] text-muted">
                      {formatDateTime(s.completedAt ?? s.createdAt, locale)} · {t('admin.sessions.status')}: {enumLabel(t, 'admin.sessions.statusValue', s.status)}
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {s.issues.map((issue) => (
                      <Badge key={issue} variant={issue === 'integrity_missing' || issue === 'transcript_needs_reevaluation' ? 'warning' : 'destructive'}>
                        {t(`admin.sessions.issue.${issue}`)}
                      </Badge>
                    ))}
                  </div>
                </div>
                {(s.richMediaError || s.evaluationError) && (
                  <p className="break-words rounded-md bg-surface-raised px-3 py-2 text-[12px] text-muted">
                    {s.richMediaError ?? s.evaluationError}
                  </p>
                )}
                <div className="flex flex-wrap gap-2">
                  {has('rich_media_failed') && (
                    <Button size="xs" variant="secondary" loading={busy === `${s.sessionId}:rich_media`}
                      onClick={() => void retry(s, 'rich_media')}>
                      {t('admin.sessions.retryRichMedia')}
                    </Button>
                  )}
                  {has('integrity_missing') && (
                    <Button size="xs" variant="secondary" loading={busy === `${s.sessionId}:integrity`}
                      onClick={() => void retry(s, 'integrity')}>
                      {t('admin.sessions.retryIntegrity')}
                    </Button>
                  )}
                  {(has('evaluation_failed') || has('transcript_needs_reevaluation')) && (
                    <Button size="xs" loading={busy === `${s.sessionId}:evaluate`} onClick={() => void reEvaluate(s)}>
                      {t('admin.sessions.reEvaluate')}
                    </Button>
                  )}
                  <Link href={`/reports/${encodeURIComponent(s.sessionId)}`}
                    className="inline-flex items-center rounded-md px-2 py-1 text-[12px] font-medium text-accent hover:underline">
                    {t('admin.sessions.openReport')}
                  </Link>
                </div>
              </Card>
            );
          })}
        </div>
      )}
      {total > PAGE_SIZE && (
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-[12px] text-muted">
          <span>{t('admin.common.range', { from: offset + 1, to: Math.min(offset + PAGE_SIZE, total), total })}</span>
          <div className="flex gap-2">
            <Button size="xs" variant="secondary" disabled={pageIndex === 0}
              onClick={() => setPageIndex((index) => Math.max(0, index - 1))}>
              {t('admin.common.prev')}
            </Button>
            <Button size="xs" variant="secondary" disabled={offset + PAGE_SIZE >= total}
              onClick={() => setPageIndex((index) => index + 1)}>
              {t('admin.common.next')}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
