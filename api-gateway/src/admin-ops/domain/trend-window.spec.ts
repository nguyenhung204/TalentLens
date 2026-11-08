import {
  TREND_METRICS,
  TREND_SERIES,
  isTrendMetric,
  isTrendRange,
  resolveTrendWindow,
} from './trend-window';

describe('trend window', () => {
  it('24h is 24 hour buckets, day ranges are N day buckets', () => {
    expect(resolveTrendWindow('24h')).toEqual({ unit: 'hour', buckets: 24 });
    expect(resolveTrendWindow('7d')).toEqual({ unit: 'day', buckets: 7 });
    expect(resolveTrendWindow('30d')).toEqual({ unit: 'day', buckets: 30 });
    expect(resolveTrendWindow('90d')).toEqual({ unit: 'day', buckets: 90 });
  });

  it('whitelists ranges and metrics', () => {
    expect(isTrendRange('1y')).toBe(false);
    expect(isTrendRange('30d')).toBe(true);
    expect(isTrendMetric('foo')).toBe(false);
    expect(isTrendMetric('dead-letters')).toBe(true);
  });

  it('every metric declares its series', () => {
    for (const m of TREND_METRICS)
      expect(TREND_SERIES[m].length).toBeGreaterThan(0);
  });
});
