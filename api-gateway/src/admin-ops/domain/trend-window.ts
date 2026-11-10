/**
 * Admin trend windows (pure). Buckets are local hours/days in Vietnam time;
 * the server always returns exactly `buckets` rows, the last one being the
 * current (incomplete) hour or day.
 */
export const TREND_TZ = 'Asia/Ho_Chi_Minh';
/** Asia/Ho_Chi_Minh has no DST, so its offset is a constant. */
export const TREND_TZ_OFFSET = '+07:00';

export const TREND_RANGES = ['24h', '7d', '30d', '90d'] as const;
export type TrendRange = (typeof TREND_RANGES)[number];
export const DEFAULT_TREND_RANGE: TrendRange = '7d';

export const TREND_METRICS = [
  'sessions',
  'quality',
  'mail',
  'dead-letters',
  'outbox',
  'admin-actions',
] as const;
export type TrendMetric = (typeof TREND_METRICS)[number];

/** Series names returned for each metric, in display order. */
export const TREND_SERIES: Readonly<Record<TrendMetric, readonly string[]>> = {
  sessions: ['created', 'completed', 'failed', 'completedOfCreated'],
  quality: ['completed', 'avgDurationSec', 'avgScore'],
  mail: ['queued', 'sent', 'delivered', 'failed'],
  'dead-letters': ['opened', 'resolved'],
  outbox: ['created', 'failed'],
  'admin-actions': ['actions'],
};

export type TrendUnit = 'hour' | 'day';

export interface TrendWindow {
  unit: TrendUnit;
  buckets: number;
}

const WINDOWS: Readonly<Record<TrendRange, TrendWindow>> = {
  '24h': { unit: 'hour', buckets: 24 },
  '7d': { unit: 'day', buckets: 7 },
  '30d': { unit: 'day', buckets: 30 },
  '90d': { unit: 'day', buckets: 90 },
};

export function isTrendRange(value: unknown): value is TrendRange {
  return (TREND_RANGES as readonly unknown[]).includes(value);
}

export function isTrendMetric(value: unknown): value is TrendMetric {
  return (TREND_METRICS as readonly unknown[]).includes(value);
}

export function resolveTrendWindow(range: TrendRange): TrendWindow {
  return WINDOWS[range];
}
