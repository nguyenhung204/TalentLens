'use client';

import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { LiveSample } from '@/stores/ops-live-store';
import { useI18n } from '@/lib/i18n';
import { ChartFrame } from './chart-frame';
import { formatClock, formatCompact, formatNumber, isFiniteNumber } from './format';
import { SeriesLegend } from './trend-chart';

export interface LiveSeries {
  key: string;
  labelKey: string;
  color: string;
  /** Reads the plotted value from a sample (null = gap). */
  value: (sample: LiveSample) => number | null;
  digits?: number;
}

/** Live charts need two points before a line means anything. */
export const LIVE_MIN_POINTS = 2;

interface LiveTooltipProps {
  active?: boolean;
  label?: number;
  payload?: Array<{ dataKey?: string | number; value?: number | null }>;
  series: LiveSeries[];
}

function LiveTooltip({ active, label, payload, series }: LiveTooltipProps) {
  const { t, locale } = useI18n();
  if (!active || !payload?.length) return null;
  return (
    <div className="rounded-md border border-border bg-surface-overlay px-3 py-2 text-[12px] shadow-md">
      <p className="mb-1 font-medium text-foreground">{formatClock(Number(label), locale)}</p>
      {series.map((s) => {
        const item = payload.find((p) => p.dataKey === s.key);
        return (
          <p key={s.key} className="flex items-center gap-2 text-muted">
            <span aria-hidden="true" className="inline-block h-2 w-2 rounded-full" style={{ background: s.color }} />
            <span>{t(s.labelKey)}</span>
            <span className="ml-auto pl-3 font-medium tabular-nums text-foreground">
              {formatNumber(typeof item?.value === 'number' ? item.value : null, locale, s.digits ?? 0)}
            </span>
          </p>
        );
      })}
    </div>
  );
}

/**
 * Line chart over the client-side live buffer (last 30 min of 15 s polls).
 * Failed polls are null and leave a gap (`connectNulls={false}`).
 */
export function LiveChart({
  title,
  samples,
  series,
  height = 200,
}: {
  title: string;
  samples: LiveSample[];
  series: LiveSeries[];
  height?: number;
}) {
  const { t, locale } = useI18n();
  const rows = samples.map((sample) => {
    const row: Record<string, number | null> = { t: sample.t };
    for (const s of series) row[s.key] = s.value(sample);
    return row;
  });
  const plotHeight = Math.max(80, height - 28);
  // Every poll so far failed (all null): say so instead of an empty frame.
  const anyValue = rows.some((row) => series.some((s) => isFiniteNumber(row[s.key])));
  const state = samples.length < LIVE_MIN_POINTS ? 'collecting' : anyValue ? 'ready' : 'noSignal';

  return (
    <ChartFrame title={title} state={state} height={height}>
      <div className="flex h-full flex-col gap-2">
        <SeriesLegend series={series} values={rows[rows.length - 1]} caption={t('adminConsole.chart.legendNow')} />
        <ResponsiveContainer width="100%" height={plotHeight} initialDimension={{ width: 600, height: plotHeight }}>
          <LineChart data={rows} margin={{ top: 4, right: 8, bottom: 0, left: -12 }}>
            <CartesianGrid vertical={false} stroke="var(--color-border)" />
            <XAxis
              dataKey="t"
              type="number"
              scale="time"
              domain={['dataMin', 'dataMax']}
              tickFormatter={(v: number) => formatClock(v, locale)}
              tick={{ fontSize: 11, fill: 'var(--color-muted)' }}
              tickLine={false}
              axisLine={{ stroke: 'var(--color-border)' }}
              minTickGap={24}
            />
            <YAxis
              allowDecimals={false}
              tickFormatter={(v: number) => formatCompact(v, locale)}
              tick={{ fontSize: 11, fill: 'var(--color-muted)' }}
              tickLine={false}
              axisLine={false}
              width={44}
            />
            <Tooltip cursor={{ stroke: 'var(--color-border-strong)' }} content={<LiveTooltip series={series} />} />
            {series.map((s) => (
              <Line
                key={s.key}
                dataKey={s.key}
                type="monotone"
                stroke={s.color}
                strokeWidth={2}
                dot={false}
                activeDot={{ r: 4 }}
                connectNulls={false}
                isAnimationActive={false}
              />
            ))}
          </LineChart>
        </ResponsiveContainer>
      </div>
    </ChartFrame>
  );
}
