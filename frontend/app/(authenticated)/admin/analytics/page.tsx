'use client';

import { Suspense } from 'react';
import { Card } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { ErrorBanner, PageHeader } from '@/components/admin/admin-ui';
import { ChartFrame, type ChartState } from '@/components/admin/charts/chart-frame';
import { NO_VALUE, formatNumber, isAllEmpty, seriesColor } from '@/components/admin/charts/format';
import { RangeSelect } from '@/components/admin/charts/range-select';
import { TrendCard } from '@/components/admin/charts/trend-card';
import { TrendChart } from '@/components/admin/charts/trend-chart';
import { completionRateBuckets, computeAnalyticsKpis } from '@/features/admin/analytics-kpis';
import { useRangeParam } from '@/hooks/admin/use-range-param';
import { useTrend } from '@/hooks/admin/use-trend';
import { useI18n, type TFunction } from '@/lib/i18n';

/** Localized duration, e.g. "3 phút 5 giây" / "3m 5s". */
function formatDuration(seconds: number | null, t: TFunction): string {
  if (seconds === null || !Number.isFinite(seconds)) return NO_VALUE;
  const total = Math.max(0, Math.round(seconds));
  return t('admin.analytics.duration', { minutes: Math.floor(total / 60), seconds: total % 60 });
}

/** Access is enforced once by the admin layout (AdminGuard); no per-page check. */
export default function AnalyticsPage() {
  return (
    <Suspense fallback={<Skeleton className="h-64 w-full" />}>
      <Analytics />
    </Suspense>
  );
}

function Analytics() {
  const { t, locale } = useI18n();
  const [range, setRange] = useRangeParam();
  const sessions = useTrend('sessions', range);
  const quality = useTrend('quality', range);
  const loading = sessions.isLoading || quality.isLoading;
  const failed = sessions.isError || quality.isError;
  const kpis =
    sessions.data && quality.data
      ? computeAnalyticsKpis(sessions.data.buckets, quality.data.buckets)
      : null;
  const rateBuckets = sessions.data ? completionRateBuckets(sessions.data.buckets) : [];
  const rateState: ChartState = sessions.isLoading
    ? 'loading'
    : sessions.isError || !sessions.data
      ? 'error'
      : isAllEmpty(rateBuckets, ['rate'])
        ? 'empty'
        : 'ready';

  const tiles = [
    { key: 'total', label: t('analytics.totalSessions'), value: kpis ? formatNumber(kpis.totalSessions, locale) : NO_VALUE },
    { key: 'completed', label: t('analytics.completedSessions'), value: kpis ? formatNumber(kpis.completedSessions, locale) : NO_VALUE },
    {
      key: 'rate',
      label: t('adminConsole.analytics.completionRate'),
      value: kpis?.completionRate != null ? `${Math.round(kpis.completionRate * 100)}%` : NO_VALUE,
    },
    { key: 'duration', label: t('analytics.avgDuration'), value: formatDuration(kpis?.avgDurationSec ?? null, t) },
    {
      key: 'score',
      label: t('analytics.avgScore'),
      value: kpis?.avgScore != null ? `${formatNumber(kpis.avgScore, locale, 1)} / 10` : NO_VALUE,
    },
  ];

  return (
    <div className="space-y-5">
      <PageHeader
        title={t('analytics.title')}
        subtitle={t('adminConsole.analytics.subtitle')}
        actions={<RangeSelect value={range} onChange={setRange} />}
      />
      {failed && (
        <ErrorBanner
          message={t('admin.analytics.loadError')}
          onRetry={() => {
            void sessions.refetch();
            void quality.refetch();
          }}
        />
      )}
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-5">
        {tiles.map((tile) => (
          <Card key={tile.key} data-testid={`kpi-${tile.key}`} className="flex flex-col gap-1">
            <span className="text-[12px] text-muted">{tile.label}</span>
            {loading ? (
              <Skeleton className="h-7 w-20" />
            ) : (
              <span className="text-[24px] font-semibold tabular-nums text-foreground">{tile.value}</span>
            )}
          </Card>
        ))}
      </div>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <TrendCard
          metric="sessions"
          range={range}
          title={t('adminConsole.analytics.sessionsPerDay')}
          series={[
            { key: 'created', labelKey: 'adminConsole.series.created', color: seriesColor(0), kind: 'bar' },
            { key: 'completed', labelKey: 'adminConsole.series.completed', color: seriesColor(1), kind: 'bar' },
          ]}
        />
        <ChartFrame
          title={t('adminConsole.analytics.completionPerDay')}
          state={rateState}
          onRetry={() => void sessions.refetch()}
          height={220}
        >
          {sessions.data && (
            <TrendChart
              data={rateBuckets}
              unit={sessions.data.unit}
              height={220}
              series={[{ key: 'rate', labelKey: 'adminConsole.series.ratePercent', color: seriesColor(0), kind: 'line', digits: 1, legend: 'none' }]}
            />
          )}
        </ChartFrame>
        <TrendCard
          metric="quality"
          range={range}
          title={t('adminConsole.analytics.durationPerDay')}
          series={[{ key: 'avgDurationSec', labelKey: 'adminConsole.series.avgDurationSec', color: seriesColor(0), kind: 'line', legend: 'none' }]}
        />
        <TrendCard
          metric="quality"
          range={range}
          title={t('adminConsole.analytics.scorePerDay')}
          series={[{ key: 'avgScore', labelKey: 'adminConsole.series.avgScore', color: seriesColor(0), kind: 'line', digits: 1, legend: 'none' }]}
        />
      </div>
    </div>
  );
}
