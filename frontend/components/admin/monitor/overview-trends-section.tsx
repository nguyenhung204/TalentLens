'use client';

import { TrendCard } from '@/components/admin/charts/trend-card';
import { seriesColor } from '@/components/admin/charts/format';
import type { TrendRange } from '@/features/admin/trend-types';
import { useI18n } from '@/lib/i18n';

/** The four headline trends of the overview (each chart loads and fails alone). */
export function OverviewTrendsSection({ range }: { range: TrendRange }) {
  const { t } = useI18n();
  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
      <TrendCard
        metric="sessions"
        range={range}
        title={t('adminConsole.trend.sessions')}
        series={[
          { key: 'created', labelKey: 'adminConsole.series.created', color: seriesColor(0), kind: 'bar' },
          { key: 'completed', labelKey: 'adminConsole.series.completed', color: seriesColor(1), kind: 'bar' },
          { key: 'failed', labelKey: 'adminConsole.series.failed', color: seriesColor(2), kind: 'line' },
        ]}
      />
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
      <TrendCard
        metric="dead-letters"
        range={range}
        title={t('adminConsole.trend.deadLetters')}
        series={[
          { key: 'opened', labelKey: 'adminConsole.series.opened', color: seriesColor(0), kind: 'bar' },
          { key: 'resolved', labelKey: 'adminConsole.series.resolved', color: seriesColor(1), kind: 'bar' },
        ]}
      />
      <TrendCard
        metric="outbox"
        range={range}
        title={t('adminConsole.trend.outbox')}
        series={[
          { key: 'created', labelKey: 'adminConsole.series.created', color: seriesColor(0), kind: 'line' },
          { key: 'failed', labelKey: 'adminConsole.series.failed', color: seriesColor(1), kind: 'line' },
        ]}
      />
    </div>
  );
}
