import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { completionRateBuckets, computeAnalyticsKpis } from '@/features/admin/analytics-kpis';
import type { TrendBucket } from '@/features/admin/trend-types';

/**
 * Property tests for the analytics KPIs computed from trend buckets
 * (replaces the old single-aggregate analytics store).
 */

const bucketArb = fc.record({
  created: fc.nat({ max: 500 }),
  completed: fc.nat({ max: 500 }),
  avgDurationSec: fc.option(fc.double({ min: 0, max: 7200, noNaN: true }), { nil: null }),
  avgScore: fc.option(fc.double({ min: 0, max: 10, noNaN: true }), { nil: null }),
});

function toBuckets(rows: Array<{ created: number; completed: number; avgDurationSec: number | null; avgScore: number | null }>) {
  const sessions: TrendBucket[] = rows.map((r, i) => ({
    t: String(i),
    created: r.created,
    completed: r.completed,
    failed: 0,
    completedOfCreated: Math.min(r.created, r.completed),
  }));
  const quality: TrendBucket[] = rows.map((r, i) => ({
    t: String(i),
    completed: r.completed,
    avgDurationSec: r.completed > 0 ? r.avgDurationSec : null,
    avgScore: r.completed > 0 ? r.avgScore : null,
  }));
  return { sessions, quality };
}

describe('Property: analytics KPIs from trend buckets', () => {
  it('totals are sums and no KPI is ever NaN or Infinity', () => {
    fc.assert(
      fc.property(fc.array(bucketArb, { maxLength: 90 }), (rows) => {
        const { sessions, quality } = toBuckets(rows);
        const kpis = computeAnalyticsKpis(sessions, quality);
        expect(kpis.totalSessions).toBe(rows.reduce((s, r) => s + r.created, 0));
        expect(kpis.completedSessions).toBe(rows.reduce((s, r) => s + r.completed, 0));
        for (const value of [kpis.completionRate, kpis.avgDurationSec, kpis.avgScore]) {
          expect(value === null || Number.isFinite(value)).toBe(true);
        }
        expect(kpis.completionRate === null || (kpis.completionRate >= 0 && kpis.completionRate <= 1)).toBe(true);
      }),
      { numRuns: 200 },
    );
  });

  it('the weighted average score stays within the per-bucket min and max', () => {
    fc.assert(
      fc.property(fc.array(bucketArb, { minLength: 1, maxLength: 30 }), (rows) => {
        const { sessions, quality } = toBuckets(rows);
        const scores = rows.filter((r) => r.completed > 0 && r.avgScore !== null).map((r) => r.avgScore as number);
        const { avgScore } = computeAnalyticsKpis(sessions, quality);
        if (scores.length === 0) {
          expect(avgScore).toBeNull();
        } else {
          expect(avgScore!).toBeGreaterThanOrEqual(Math.min(...scores) - 1e-9);
          expect(avgScore!).toBeLessThanOrEqual(Math.max(...scores) + 1e-9);
        }
      }),
      { numRuns: 200 },
    );
  });

  it('per-bucket completion rate is null exactly where nothing was created', () => {
    fc.assert(
      fc.property(fc.array(bucketArb, { maxLength: 30 }), (rows) => {
        const { sessions } = toBuckets(rows);
        completionRateBuckets(sessions).forEach((b, i) => {
          if (rows[i].created === 0) expect(b.rate).toBeNull();
          else {
            expect(b.rate as number).toBeGreaterThanOrEqual(0);
            expect(b.rate as number).toBeLessThanOrEqual(100);
          }
        });
      }),
      { numRuns: 200 },
    );
  });
});
