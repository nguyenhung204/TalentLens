'use client';

import Link from 'next/link';
import { ArrowRight } from '@phosphor-icons/react';
import { Card } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { formatDateTime } from '@/components/admin/admin-ui';
import { formatNumber } from '@/components/admin/charts/format';
import type { OpsStatus } from '@/features/admin/types';
import { useI18n } from '@/lib/i18n';

const RICH_MEDIA_STATES = ['pending', 'processing', 'retry_wait', 'failed'] as const;

function Counter({ label, value }: { label: string; value: number | string }) {
  const { locale } = useI18n();
  return (
    <div>
      <dt className="text-[12px] text-muted">{label}</dt>
      <dd className="text-[20px] font-semibold tabular-nums">
        {typeof value === 'number' ? formatNumber(value, locale) : value}
      </dd>
    </div>
  );
}

/** Outbox, rich-media jobs and the last-24h evaluation/integrity pipeline. */
export function PipelineQueuesSection({
  status,
  isLoading,
}: {
  status: OpsStatus | undefined;
  isLoading: boolean;
}) {
  const { t, locale } = useI18n();
  if (isLoading) return <Skeleton className="h-32 w-full" />;
  if (!status) {
    return <Card className="text-[13px] text-muted">{t('adminConsole.common.unavailable')}</Card>;
  }
  const failedSections = (name: string) => status.errors.includes(name);
  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
      <Card className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-[14px] font-semibold">{t('admin.status.outbox.title')}</h2>
          <Link href="/admin/incidents/outbox" className="flex items-center gap-1 text-[12px] font-medium text-accent">
            {t('admin.common.viewDetail')} <ArrowRight size={12} aria-hidden="true" />
          </Link>
        </div>
        {failedSections('outbox') ? (
          <p className="text-[13px] text-muted">{t('adminConsole.common.unavailable')}</p>
        ) : (
          <dl className="flex flex-wrap gap-6">
            <Counter label={t('adminConsole.pipeline.pending')} value={status.outbox.pending} />
            <Counter label={t('adminConsole.pipeline.failed')} value={status.outbox.failed} />
            <Counter
              label={t('adminConsole.pipeline.oldestPending')}
              value={formatDateTime(status.outbox.oldestPendingAt, locale)}
            />
          </dl>
        )}
      </Card>
      <Card className="space-y-3">
        <h2 className="text-[14px] font-semibold">{t('adminConsole.pipeline.richMedia')}</h2>
        {failedSections('richMedia') ? (
          <p className="text-[13px] text-muted">{t('adminConsole.common.unavailable')}</p>
        ) : (
          <dl className="flex flex-wrap gap-6">
            {RICH_MEDIA_STATES.map((key) => (
              <Counter key={key} label={t(`adminConsole.richMedia.${key}`)} value={status.richMedia[key] ?? 0} />
            ))}
          </dl>
        )}
      </Card>
      <Card className="space-y-3">
        <h2 className="text-[14px] font-semibold">{t('adminConsole.pipeline.last24h')}</h2>
        {failedSections('pipeline24h') ? (
          <p className="text-[13px] text-muted">{t('adminConsole.common.unavailable')}</p>
        ) : (
          <dl className="flex flex-wrap gap-6">
            <Counter label={t('adminConsole.pipeline.evaluating')} value={status.pipeline24h.evaluating} />
            <Counter label={t('adminConsole.pipeline.evaluationFailed')} value={status.pipeline24h.evaluationFailed} />
            <Counter label={t('adminConsole.pipeline.integrityMissing')} value={status.pipeline24h.integrityMissing} />
          </dl>
        )}
        <p className="text-[12px] text-muted">{t('adminConsole.pipeline.temporalNote')}</p>
      </Card>
    </div>
  );
}
