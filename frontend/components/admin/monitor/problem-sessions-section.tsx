'use client';

import Link from 'next/link';
import { useState } from 'react';
import type { ColumnDef } from '@tanstack/react-table';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { DataTable } from '@/components/data-table';
import { confirmModal } from '@/components/confirm-dialog';
import { showToast } from '@/components/toast-stack';
import { ErrorBanner, enumLabel, formatDateTime } from '@/components/admin/admin-ui';
import { reEvaluateSession, retrySessionStep } from '@/features/admin/api';
import type { ProblemSession, SessionRetryStep } from '@/features/admin/types';
import { useProblemSessions } from '@/hooks/admin/use-problem-sessions';
import { ApiRequestError } from '@/lib/api-client';
import { adminErrorText } from '@/components/admin/people/admin-error-text';
import { useI18n } from '@/lib/i18n';

/** Paged problem-session table with the per-row retry actions. */
export function ProblemSessionsSection({
  status,
  pageIndex,
  pageSize,
  onPageChange,
  onPageSizeChange,
}: {
  status: string;
  pageIndex: number;
  pageSize: number;
  onPageChange: (index: number) => void;
  onPageSizeChange: (size: number) => void;
}) {
  const { t, locale } = useI18n();
  const [busy, setBusy] = useState<string | null>(null);
  const { data, isLoading, isError, error, refetch } = useProblemSessions({
    status: status || undefined,
    page: pageIndex + 1,
    pageSize,
  });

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
      await refetch();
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
      await refetch();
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

  const columns: ColumnDef<ProblemSession, unknown>[] = [
    {
      id: 'session',
      header: t('adminConsole.sessions.session'),
      cell: ({ row: { original: s } }) => (
        <div className="min-w-0">
          <p className="font-medium text-foreground">{s.candidateName ?? t('admin.sessions.unknownCandidate')}</p>
          {s.campaignTitle && <p className="text-[12px] text-muted">{s.campaignTitle}</p>}
        </div>
      ),
    },
    {
      id: 'time',
      header: t('adminConsole.sessions.time'),
      cell: ({ row: { original: s } }) => (
        <span className="whitespace-nowrap text-[12px] text-muted">{formatDateTime(s.completedAt ?? s.createdAt, locale)}</span>
      ),
    },
    {
      id: 'status',
      header: t('admin.sessions.status'),
      cell: ({ row: { original: s } }) => enumLabel(t, 'admin.sessions.statusValue', s.status),
    },
    {
      id: 'issues',
      header: t('adminConsole.sessions.issues'),
      cell: ({ row: { original: s } }) => (
        <div className="flex flex-wrap gap-1">
          {s.issues.map((issue) => (
            <Badge key={issue} variant={issue === 'integrity_missing' || issue === 'transcript_needs_reevaluation' ? 'warning' : 'destructive'}>
              {t(`admin.sessions.issue.${issue}`)}
            </Badge>
          ))}
        </div>
      ),
    },
    {
      id: 'actions',
      header: t('adminConsole.sessions.actions'),
      cell: ({ row: { original: s } }) => {
        const has = (issue: string) => s.issues.includes(issue as ProblemSession['issues'][number]);
        return (
          <div className="flex flex-wrap gap-1.5">
            {has('rich_media_failed') && (
              <Button size="xs" variant="secondary" loading={busy === `${s.sessionId}:rich_media`} onClick={() => void retry(s, 'rich_media')}>
                {t('admin.sessions.retryRichMedia')}
              </Button>
            )}
            {has('integrity_missing') && (
              <Button size="xs" variant="secondary" loading={busy === `${s.sessionId}:integrity`} onClick={() => void retry(s, 'integrity')}>
                {t('admin.sessions.retryIntegrity')}
              </Button>
            )}
            {(has('evaluation_failed') || has('transcript_needs_reevaluation')) && (
              <Button size="xs" loading={busy === `${s.sessionId}:evaluate`} onClick={() => void reEvaluate(s)}>
                {t('admin.sessions.reEvaluate')}
              </Button>
            )}
            <Link href={`/reports/${encodeURIComponent(s.sessionId)}`} className="inline-flex items-center px-1 text-[12px] font-medium text-accent hover:underline">
              {t('admin.sessions.openReport')}
            </Link>
          </div>
        );
      },
    },
  ];

  return (
    <div className="space-y-3">
      {isError && (
        <ErrorBanner
          message={adminErrorText(t, error, 'admin.sessions.loadError')}
          onRetry={() => void refetch()}
        />
      )}
      {!(isError && !data) && (
        <DataTable
          columns={columns}
          data={data?.items ?? []}
          isLoading={isLoading}
          emptyMessage={isError ? adminErrorText(t, error, 'admin.sessions.loadError') : t('admin.sessions.empty')}
          manualPagination
          pageSize={pageSize}
          pageIndex={pageIndex}
          pageCount={Math.max(1, data?.totalPages ?? 1)}
          totalItems={data?.total ?? 0}
          onPageChange={onPageChange}
          onPageSizeChange={onPageSizeChange}
        />
      )}
    </div>
  );
}
