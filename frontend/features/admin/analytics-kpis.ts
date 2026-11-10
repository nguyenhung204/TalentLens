import type { TrendBucket } from './trend-types';

export interface AnalyticsKpis {
  totalSessions: number;
  completedSessions: number;
  /**
   * Of the sessions created in the range, the share that completed (0..1, same
   * cohort so never above 1); null when nothing was created or the gateway sent no
   * `completedOfCreated`.
   */
  completionRate: number | null;
  /** Weighted by completed sessions per bucket; null without completed sessions. */
  avgDurationSec: number | null;
  avgScore: number | null;
}

function num(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** Average of per-bucket averages, weighted by each bucket's completed count. */
function weightedAverage(buckets: TrendBucket[], key: string): number | null {
  let weight = 0;
  let sum = 0;
  for (const b of buckets) {
    const avg = num(b[key]);
    const n = num(b.completed) ?? 0;
    if (avg === null || n <= 0) continue;
    sum += avg * n;
    weight += n;
  }
  return weight > 0 ? sum / weight : null;
}

/** Σ completedOfCreated / Σ created; null when a bucket lacks the series (older gateway) or nothing was created. */
function cohortRate(sessions: TrendBucket[]): number | null {
  let created = 0;
  let done = 0;
  for (const b of sessions) {
    const doneInBucket = num(b.completedOfCreated);
    if (doneInBucket === null) return null;
    created += num(b.created) ?? 0;
    done += doneInBucket;
  }
  return created > 0 ? done / created : null;
}

/**
 * Pure: KPI tiles from the `sessions` and `quality` trend buckets of the same
 * range. Never returns NaN/Infinity: empty denominators give null.
 */
export function computeAnalyticsKpis(
  sessions: TrendBucket[],
  quality: TrendBucket[],
): AnalyticsKpis {
  const totalSessions = sessions.reduce((sum, b) => sum + (num(b.created) ?? 0), 0);
  const completedSessions = quality.reduce((sum, b) => sum + (num(b.completed) ?? 0), 0);
  return {
    totalSessions,
    completedSessions,
    completionRate: cohortRate(sessions),
    avgDurationSec: weightedAverage(quality, 'avgDurationSec'),
    avgScore: weightedAverage(quality, 'avgScore'),
  };
}

/**
 * Per-bucket completion rate (%) of the sessions created in that bucket
 * (`completedOfCreated / created`); null where nothing was created or the series is missing.
 */
export function completionRateBuckets(sessions: TrendBucket[]): TrendBucket[] {
  return sessions.map((b) => {
    const created = num(b.created) ?? 0;
    const done = num(b.completedOfCreated);
    return { t: b.t, rate: created > 0 && done !== null ? Math.round((done / created) * 1000) / 10 : null };
  });
}
