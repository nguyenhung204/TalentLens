'use client';

import { Badge } from '@/components/ui/badge';
import { Card } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { ErrorBanner, formatDateTime } from '@/components/admin/admin-ui';
import type { RetentionStatus } from '@/features/admin/config-api';
import { useRetentionStatus } from '@/hooks/admin/use-retention';
import { adminErrorText } from '@/components/admin/people/admin-error-text';
import { useI18n } from '@/lib/i18n';

const RUN_VARIANT = { running: 'warning', succeeded: 'success', failed: 'destructive' } as const;

function Fact({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div>
      <dt className="text-[11px] uppercase text-muted">{label}</dt>
      <dd className="mt-0.5 text-[14px] tabular-nums text-foreground">{value}</dd>
    </div>
  );
}

/** Retention: env policy (read-only), latest purge run, expired backlog. */
export function RetentionSection() {
  const { t } = useI18n();
  const { data, isLoading, isError, error, refetch } = useRetentionStatus();

  if (isLoading) return <Skeleton className="h-48 w-full" />;
  if (isError || !data) {
    return (
      <ErrorBanner
        message={adminErrorText(t, error, 'adminConsole.retention.loadError')}
        onRetry={() => void refetch()}
      />
    );
  }
  return (
    <div className="space-y-4">
      <PolicyCard status={data} />
      <LastRunCard status={data} />
    </div>
  );
}

function PolicyCard({ status }: { status: RetentionStatus }) {
  const { t } = useI18n();
  const { policy } = status;
  return (
    <Card className="space-y-3">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-[14px] font-semibold text-foreground">{t('adminConsole.retention.policy')}</h2>
        <Badge variant={policy.enabled ? 'success' : 'neutral'}>
          {t(policy.enabled ? 'adminConsole.retention.enabled' : 'adminConsole.retention.disabled')}
        </Badge>
      </div>
      <dl className="grid grid-cols-2 gap-4 md:grid-cols-4">
        <Fact label={t('adminConsole.retention.defaultDays')} value={t('adminConsole.retention.days', { days: policy.defaultDays })} />
        <Fact label={t('adminConsole.retention.batchSize')} value={policy.batchSize} />
        <Fact label={t('adminConsole.retention.maxBatches')} value={policy.maxBatchesPerRun} />
        <Fact label={t('adminConsole.retention.interval')} value={t('adminConsole.retention.hours', { hours: policy.intervalHours })} />
      </dl>
      <p className="text-[12px] text-muted">{t('adminConsole.retention.envHint')}</p>
    </Card>
  );
}

function LastRunCard({ status }: { status: RetentionStatus }) {
  const { t, locale } = useI18n();
  const run = status.lastRun;
  const backlog = status.expiredBacklogCapped
    ? t('adminConsole.retention.backlogCapped', { count: status.expiredBacklog })
    : status.expiredBacklog;
  return (
    <Card className="space-y-3">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-[14px] font-semibold text-foreground">{t('adminConsole.retention.lastRun')}</h2>
        {run && <Badge variant={RUN_VARIANT[run.status]}>{t(`adminConsole.retention.run.${run.status}`)}</Badge>}
      </div>
      {run ? (
        <dl className="grid grid-cols-2 gap-4 md:grid-cols-4">
          <Fact label={t('adminConsole.retention.startedAt')} value={formatDateTime(run.startedAt, locale)} />
          <Fact label={t('adminConsole.retention.finishedAt')} value={formatDateTime(run.finishedAt, locale)} />
          <Fact label={t('adminConsole.retention.removed')} value={run.summary.removed ?? '-'} />
          <Fact label={t('adminConsole.retention.failedRows')} value={run.summary.failed ?? '-'} />
        </dl>
      ) : (
        <p className="text-[13px] text-muted">{t('adminConsole.retention.never')}</p>
      )}
      {run?.error && (
        <p role="alert" className="break-words rounded-md bg-destructive-subtle px-3 py-2 text-[12px] text-destructive">
          {run.error}
        </p>
      )}
      <dl className="grid grid-cols-2 gap-4 border-t border-border/60 pt-3 md:grid-cols-4">
        <Fact label={t('adminConsole.retention.nextRun')} value={formatDateTime(status.nextRunEstimate, locale)} />
        <Fact label={t('adminConsole.retention.backlog')} value={backlog} />
      </dl>
      <p className="text-[12px] text-muted">{t('adminConsole.retention.nextRunHint')}</p>
    </Card>
  );
}
