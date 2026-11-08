'use client';

import { Suspense } from 'react';
import { Skeleton } from '@/components/ui/skeleton';
import { PageHeader } from '@/components/admin/admin-ui';
import { RangeSelect } from '@/components/admin/charts/range-select';
import { TrendCard } from '@/components/admin/charts/trend-card';
import { seriesColor } from '@/components/admin/charts/format';
import { MailQueueSection } from '@/components/admin/monitor/mail-queue-section';
import { useRangeParam } from '@/hooks/admin/use-range-param';
import { useI18n } from '@/lib/i18n';

/** Mail: worker + queue (with queue actions) and the delivery trend. */
export default function AdminMonitorMailPage() {
  return (
    <Suspense fallback={<Skeleton className="h-64 w-full" />}>
      <Mail />
    </Suspense>
  );
}

function Mail() {
  const { t } = useI18n();
  const [range, setRange] = useRangeParam();
  return (
    <div className="space-y-5">
      <PageHeader title={t('admin.mail.title')} subtitle={t('admin.mail.subtitle')} />
      <MailQueueSection />
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-[15px] font-semibold text-foreground">{t('adminConsole.overview.trends')}</h2>
        <RangeSelect value={range} onChange={setRange} />
      </div>
      <TrendCard
        metric="mail"
        range={range}
        title={t('adminConsole.trend.mail')}
        series={[
          { key: 'queued', labelKey: 'adminConsole.series.queued', color: seriesColor(0), kind: 'line' },
          { key: 'sent', labelKey: 'adminConsole.series.sent', color: seriesColor(1), kind: 'line' },
          { key: 'delivered', labelKey: 'adminConsole.series.delivered', color: seriesColor(2), kind: 'line' },
          { key: 'failed', labelKey: 'adminConsole.series.failed', color: seriesColor(3), kind: 'line' },
        ]}
      />
    </div>
  );
}
