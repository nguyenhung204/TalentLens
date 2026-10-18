'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { Skeleton } from '@/components/ui/skeleton';
import { confirmModal } from '@/components/confirm-dialog';
import { showToast } from '@/components/toast-stack';
import { ErrorBanner, PageHeader, formatDateTime } from '@/components/admin/admin-ui';
import { listProblemSessions, reEvaluateSession, retrySessionStep } from '@/features/admin/api';
import type { ProblemSession, SessionRetryStep } from '@/features/admin/types';
import { ApiRequestError } from '@/lib/api-client';
import { useI18n } from '@/lib/i18n';

export default function AdminSessionsPage() {
  const { t, locale } = useI18n();
  const [items, setItems] = useState<ProblemSession[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      setItems(await listProblemSessions());
    } catch (e) {
      setError(e instanceof Error ? e.message : t('admin.sessions.loadError'));
    }
  }, [t]);

  useEffect(() => {
    void load();
  }, [load]);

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
      {error && <ErrorBanner message={error} onRetry={() => void load()} />}
      {items === null && !error ? (
        <Card className="space-y-3">{[1, 2, 3].map((i) => <Skeleton key={i} className="h-10 w-full" />)}</Card>
      ) : items && items.length === 0 ? (
        <EmptyState title={t('admin.sessions.empty')} description={t('admin.sessions.emptyHint')} />
      ) : (
        <div className="space-y-3">
          {(items ?? []).map((s) => {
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
                      {formatDateTime(s.completedAt ?? s.createdAt, locale)} · {t('admin.sessions.status')}: {s.status}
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
    </div>
  );
}
