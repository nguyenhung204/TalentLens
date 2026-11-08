import type { TrendUnit } from '@/features/admin/trend-types';

/** Shown instead of NaN/Infinity/null (plain hyphen, per the zero-em-dash UI rule). */
export const NO_VALUE = '-';

/** Categorical series colours, fixed order (light/dark steps live in globals.css). */
export const SERIES_COLORS = [
  'var(--chart-1)',
  'var(--chart-2)',
  'var(--chart-3)',
  'var(--chart-4)',
] as const;

export function seriesColor(index: number): string {
  return SERIES_COLORS[index % SERIES_COLORS.length];
}

export function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/** Locale number, `-` for null / non-finite. */
export function formatNumber(
  value: number | null | undefined,
  locale: string,
  fractionDigits = 0,
): string {
  if (!isFiniteNumber(value)) return NO_VALUE;
  return value.toLocaleString(locale === 'vi' ? 'vi-VN' : 'en-GB', {
    minimumFractionDigits: fractionDigits,
    maximumFractionDigits: fractionDigits,
  });
}

/** Short axis label for big numbers: 1,2 Tr (vi) / 1.2M (en); `` for non-finite. */
export function formatCompact(value: unknown, locale: string): string {
  if (!isFiniteNumber(value)) return '';
  return value.toLocaleString(locale === 'vi' ? 'vi-VN' : 'en-GB', {
    notation: 'compact',
    maximumFractionDigits: 1,
  });
}

/** Ratio as a percentage; a zero/absent denominator gives `-`, never NaN. */
export function formatRatio(
  numerator: number | null | undefined,
  denominator: number | null | undefined,
): string {
  if (!isFiniteNumber(numerator) || !isFiniteNumber(denominator) || denominator <= 0) {
    return NO_VALUE;
  }
  return `${Math.round((numerator / denominator) * 100)}%`;
}

/**
 * Axis label of a bucket. `t` is already local wall-clock time with an
 * offset (`2026-11-08T13:00:00+07:00`), so it is sliced, not re-zoned.
 */
export function formatBucketTick(t: string, unit: TrendUnit): string {
  if (typeof t !== 'string' || t.length < 16) return '';
  return unit === 'hour' ? `${t.slice(11, 13)}:00` : `${t.slice(8, 10)}/${t.slice(5, 7)}`;
}

/** Tooltip label: full local date (and hour), suffixed with the zone. */
export function formatBucketFull(t: string, unit: TrendUnit): string {
  if (typeof t !== 'string' || t.length < 16) return '';
  const day = `${t.slice(8, 10)}/${t.slice(5, 7)}/${t.slice(0, 4)}`;
  return unit === 'hour' ? `${day} ${t.slice(11, 13)}:00 (GMT+7)` : `${day} (GMT+7)`;
}

/** Live-chart axis label: HH:mm in the viewer's clock. */
export function formatClock(ms: number, locale: string): string {
  if (!isFiniteNumber(ms)) return '';
  return new Date(ms).toLocaleTimeString(locale === 'vi' ? 'vi-VN' : 'en-GB', {
    hour: '2-digit',
    minute: '2-digit',
  });
}

/** True when every numeric value of every series is 0 or null (nothing to show). */
export function isAllEmpty(rows: Array<Record<string, unknown>>, keys: string[]): boolean {
  return rows.every((row) => keys.every((k) => !isFiniteNumber(row[k]) || row[k] === 0));
}
