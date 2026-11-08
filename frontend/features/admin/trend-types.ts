/** Mirrors api-gateway/src/admin-ops/domain/trend-window.ts (E1). */
export type TrendMetric =
  | 'sessions'
  | 'quality'
  | 'mail'
  | 'dead-letters'
  | 'outbox'
  | 'admin-actions';

export const TREND_RANGES = ['24h', '7d', '30d', '90d'] as const;
export type TrendRange = (typeof TREND_RANGES)[number];
export const DEFAULT_TREND_RANGE: TrendRange = '7d';

export type TrendUnit = 'hour' | 'day';

/** One local bucket: `t` = bucket start with offset (`2026-11-08T00:00:00+07:00`). */
export interface TrendBucket {
  t: string;
  [series: string]: number | string | null;
}

export interface TrendResult {
  metric: TrendMetric;
  range: TrendRange;
  unit: TrendUnit;
  timezone: string;
  series: string[];
  buckets: TrendBucket[];
}

export function isTrendRange(value: unknown): value is TrendRange {
  return (TREND_RANGES as readonly unknown[]).includes(value);
}
