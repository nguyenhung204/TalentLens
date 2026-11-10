'use client';

import type { TrendMetric, TrendRange } from '@/features/admin/trend-types';
import { useTrend } from '@/hooks/admin/use-trend';
import { useI18n } from '@/lib/i18n';
import { ChartFrame, type ChartState } from './chart-frame';
import { isAllEmpty } from './format';
import { TrendChart, type TrendSeries } from './trend-chart';

/** One DB trend chart with its own query, states and retry. */
export function TrendCard({
  metric,
  range,
  title,
  series,
  height = 220,
}: {
  metric: TrendMetric;
  range: TrendRange;
  title: string;
  series: TrendSeries[];
  height?: number;
}) {
  const { t } = useI18n();
  const { data, isLoading, isError, refetch } = useTrend(metric, range);
  const state: ChartState = isLoading
    ? 'loading'
    : isError || !data
      ? 'error'
      : isAllEmpty(data.buckets, series.map((s) => s.key))
        ? 'empty'
        : 'ready';

  return (
    <ChartFrame title={title} state={state} onRetry={() => void refetch()} height={height}>
      {data && (
        <TrendChart
          data={data.buckets}
          series={series}
          unit={data.unit}
          height={height}
          legendCaption={t('adminConsole.chart.legendTotal', { range: t(`adminConsole.range.${range}`) })}
        />
      )}
    </ChartFrame>
  );
}
