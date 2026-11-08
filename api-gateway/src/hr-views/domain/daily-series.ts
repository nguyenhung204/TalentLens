/** Day buckets of the dashboard trend, in the viewer's time zone. */

export const DEFAULT_TIME_ZONE = 'Asia/Ho_Chi_Minh';
export const TREND_DAYS = 14;

/** A valid IANA zone (canonical form) or the default; never throws. */
export function resolveTimeZone(tz: string | null | undefined): string {
  if (!tz || tz.length > 64) return DEFAULT_TIME_ZONE;
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone: tz }).resolvedOptions()
      .timeZone;
  } catch {
    return DEFAULT_TIME_ZONE;
  }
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
