/** Day buckets of the dashboard trend, in the viewer's time zone. */

export const DEFAULT_TIME_ZONE = 'Asia/Ho_Chi_Minh';
export const TREND_DAYS = 14;

/**
 * Region names only ("Area/Location", or UTC/GMT). Offsets such as "+07:00"
 * are refused: Intl reads them as UTC+7 while PostgreSQL's POSIX rule reads
 * them as UTC-7, so day buckets would disagree with their labels.
 */
const IANA_NAME = /^[A-Za-z][A-Za-z_-]*(?:\/[A-Za-z0-9_+-]+){1,2}$/;

/** The zone as given when it is a valid IANA name, else the default; never throws. */
export function resolveTimeZone(tz: string | null | undefined): string {
  if (!tz || tz.length > 64) return DEFAULT_TIME_ZONE;
  if (tz !== 'UTC' && tz !== 'GMT' && !IANA_NAME.test(tz))
    return DEFAULT_TIME_ZONE;
  try {
    // Validates only; the input is returned unchanged (ICU would rename
    // Asia/Ho_Chi_Minh to Asia/Saigon).
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return tz;
  } catch {
    return DEFAULT_TIME_ZONE;
  }
}

/** PostgreSQL "time zone not recognized" (invalid_parameter_value). */
export function isUnknownTimeZoneError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const { code, message } = error as { code?: unknown; message?: unknown };
  return (
    code === '22023' &&
    typeof message === 'string' &&
    /time zone/i.test(message)
  );
}

/** `YYYY-MM-DD` of `now` in `tz`. */
export function localDate(now: Date, tz: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

/** The last `n` local dates, oldest first, ending with today in `tz`. */
export function lastNDays(now: Date, tz: string, n: number): string[] {
  const [y, m, d] = localDate(now, tz).split('-').map(Number);
  const days: string[] = [];
  for (let i = n - 1; i >= 0; i -= 1) {
    days.push(new Date(Date.UTC(y, m - 1, d - i)).toISOString().slice(0, 10));
  }
  return days;
}

export interface DailyCount {
  date: string;
  completed: number;
}

/** One entry per day of `days` (same order); missing days count 0. */
export function zeroFill(rows: DailyCount[], days: string[]): DailyCount[] {
  const byDate = new Map(rows.map((r) => [r.date, Number(r.completed)]));
  return days.map((date) => ({ date, completed: byDate.get(date) ?? 0 }));
}
