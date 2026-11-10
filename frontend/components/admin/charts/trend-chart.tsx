'use client';

import {
  Area,
  Bar,
  CartesianGrid,
  ComposedChart,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { TrendBucket, TrendUnit } from '@/features/admin/trend-types';
import { useI18n } from '@/lib/i18n';
import { formatBucketFull, formatBucketTick, formatCompact, formatNumber } from './format';

export interface TrendSeries {
  key: string;
  labelKey: string;
  color: string;
  kind: 'line' | 'bar' | 'area';
  /** Decimal places in tooltip / legend (default 0). */
  digits?: number;
  /**
   * 'sum' (default): the legend shows the total over the whole range. 'none' for
   * series that do not add up (rates, averages): the legend shows no number.
   */
  legend?: 'sum' | 'none';
}

interface TooltipPayloadItem {
  dataKey?: string | number;
  value?: number | string | null;
}

function SeriesTooltip({
  active,
  label,
  payload,
  series,
  unit,
}: {
  active?: boolean;
  label?: string;
  payload?: TooltipPayloadItem[];
  series: TrendSeries[];
  unit: TrendUnit;
}) {
  const { t, locale } = useI18n();
  if (!active || !payload?.length) return null;
  return (
    <div className="rounded-md border border-border bg-surface-overlay px-3 py-2 text-[12px] shadow-md">
      <p className="mb-1 font-medium text-foreground">{formatBucketFull(String(label ?? ''), unit)}</p>
      {series.map((s) => {
        const item = payload.find((p) => p.dataKey === s.key);
        const value = typeof item?.value === 'number' ? item.value : null;
        return (
          <p key={s.key} className="flex items-center gap-2 text-muted">
            <span aria-hidden="true" className="inline-block h-2 w-2 rounded-full" style={{ background: s.color }} />
            <span>{t(s.labelKey)}</span>
            <span className="ml-auto pl-3 font-medium tabular-nums text-foreground">
              {formatNumber(value, locale, s.digits ?? 0)}
            </span>
          </p>
        );
      })}
    </div>
  );
}

/**
 * Legend with one precomputed number per series (`values`, keyed by series key;
 * a series without an entry shows no number) and a `caption` that says what the
 * numbers are (total of the range, current value): identity is never colour
 * alone and the numbers stay readable even for low-contrast hues.
 */
export function SeriesLegend({
  series,
  values,
  caption,
}: {
  series: Array<Pick<TrendSeries, 'key' | 'labelKey' | 'color' | 'digits'>>;
  values?: Record<string, number | null>;
  caption?: string;
}) {
  const { t, locale } = useI18n();
  return (
    <ul className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px] text-muted">
      {series.map((s) => (
        <li key={s.key} className="flex items-center gap-1.5">
          <span aria-hidden="true" className="inline-block h-2 w-3 rounded-sm" style={{ background: s.color }} />
          <span>{t(s.labelKey)}</span>
          {values && s.key in values && (
            <span className="font-medium tabular-nums text-foreground" data-legend-value={values[s.key] ?? undefined}>
              {formatNumber(values[s.key], locale, s.digits ?? 0)}
            </span>
          )}
        </li>
      ))}
      {values && Object.keys(values).length > 0 && caption && <li className="ml-auto text-[11px]">{caption}</li>}
    </ul>
  );
}

/** Σ of the non-null buckets of every 'sum' series; null when all its buckets are null. */
function rangeTotals(data: TrendBucket[], series: TrendSeries[]): Record<string, number | null> {
  const totals: Record<string, number | null> = {};
  for (const s of series) {
    if (s.legend === 'none') continue;
    let sum: number | null = null;
    for (const bucket of data) {
      const v = bucket[s.key];
      if (typeof v === 'number' && Number.isFinite(v)) sum = (sum ?? 0) + v;
    }
    totals[s.key] = sum;
  }
  return totals;
}

/** Zero-filled bucket series (one axis; nulls leave gaps, never interpolate). */
export function TrendChart({
  data,
  series,
  unit,
  height = 200,
  legendCaption,
}: {
  data: TrendBucket[];
  series: TrendSeries[];
  unit: TrendUnit;
  height?: number;
  /** What the legend numbers are, e.g. "Total 7 days". */
  legendCaption?: string;
}) {
  const { locale } = useI18n();
  const plotHeight = Math.max(80, height - 28);
  return (
    <div className="flex h-full flex-col gap-2">
      <SeriesLegend series={series} values={rangeTotals(data, series)} caption={legendCaption} />
      <ResponsiveContainer width="100%" height={plotHeight} initialDimension={{ width: 600, height: plotHeight }}>
        <ComposedChart data={data} margin={{ top: 4, right: 8, bottom: 0, left: -12 }} barGap={2}>
          <CartesianGrid vertical={false} stroke="var(--color-border)" strokeDasharray="0" />
          <XAxis
            dataKey="t"
            tickFormatter={(v: string) => formatBucketTick(v, unit)}
            tick={{ fontSize: 11, fill: 'var(--color-muted)' }}
            tickLine={false}
            axisLine={{ stroke: 'var(--color-border)' }}
            minTickGap={16}
          />
          <YAxis
            allowDecimals={series.some((s) => (s.digits ?? 0) > 0)}
            tickFormatter={(v: number) => formatCompact(v, locale)}
            tick={{ fontSize: 11, fill: 'var(--color-muted)' }}
            tickLine={false}
            axisLine={false}
            width={44}
          />
          <Tooltip
            cursor={{ stroke: 'var(--color-border-strong)', fill: 'var(--color-surface-raised)' }}
            content={<SeriesTooltip series={series} unit={unit} />}
          />
          {series.map((s) =>
            s.kind === 'bar' ? (
              <Bar key={s.key} dataKey={s.key} fill={s.color} radius={[4, 4, 0, 0]} maxBarSize={24} isAnimationActive={false} />
            ) : s.kind === 'area' ? (
              <Area key={s.key} dataKey={s.key} type="monotone" stroke={s.color} strokeWidth={2} fill={s.color} fillOpacity={0.12} connectNulls={false} dot={false} isAnimationActive={false} />
            ) : (
              <Line key={s.key} dataKey={s.key} type="monotone" stroke={s.color} strokeWidth={2} connectNulls={false} dot={data.length <= 31 ? { r: 4, strokeWidth: 2, stroke: 'var(--color-surface)' } : false} activeDot={{ r: 5 }} isAnimationActive={false} />
            ),
          )}
        </ComposedChart>
      </ResponsiveContainer>
    </div>
  );
}
