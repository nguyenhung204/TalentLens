import { describe, it, expect } from 'vitest';
import type { TrendBucket } from '@/features/admin/trend-types';
import { completionRateBuckets, computeAnalyticsKpis } from '@/features/admin/analytics-kpis';

describe('completion rate by cohort (I6)', () => {
  it('AC4.8: created=1, completed=3, completedOfCreated=1 -> 100, not 300', () => {
    const sessions = [{ t: 'a', created: 1, completed: 3, failed: 0, completedOfCreated: 1 }];
    const kpis = computeAnalyticsKpis(sessions, [{ t: 'a', completed: 3 }]);
    expect(kpis.completionRate).toBe(1);
    expect(kpis.completedSessions).toBe(3);
    expect(completionRateBuckets(sessions)).toEqual([{ t: 'a', rate: 100 }]);
  });

  it('AC4.8: a gateway without completedOfCreated gives null, never a made-up number', () => {
    const sessions = [{ t: 'a', created: 4, completed: 2, failed: 0 }];
    expect(computeAnalyticsKpis(sessions, []).completionRate).toBeNull();
    expect(completionRateBuckets(sessions)).toEqual([{ t: 'a', rate: null }]);
    // one bucket lacking it is enough: a partial sum would be wrong
    const mixed: TrendBucket[] = [
      { t: 'a', created: 4, completed: 2, failed: 0, completedOfCreated: 2 },
      { t: 'b', created: 4, completed: 2, failed: 0 },
    ];
    expect(computeAnalyticsKpis(mixed, []).completionRate).toBeNull();
  });

  it('nothing created -> null; a partial range sums per cohort', () => {
    expect(computeAnalyticsKpis([{ t: 'a', created: 0, completed: 5, completedOfCreated: 0 }], []).completionRate).toBeNull();
    const sessions = [
      { t: 'a', created: 2, completed: 0, completedOfCreated: 1 },
      { t: 'b', created: 2, completed: 9, completedOfCreated: 2 },
    ];
    expect(computeAnalyticsKpis(sessions, []).completionRate).toBe(0.75);
    expect(completionRateBuckets(sessions).map((b) => b.rate)).toEqual([50, 100]);
  });
});
