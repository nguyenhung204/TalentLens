import { describe, it, expect } from 'vitest';
import { appendSample, errorSample, sampleFromStatus, type LiveSample } from '@/stores/ops-live-store';
import { validateRateLimit, perMinute } from '@/features/admin/rate-limit-validation';
import { formatBucketTick, formatRatio, isAllEmpty } from '@/components/admin/charts/format';
import { healthyStatus } from './admin-ops-fixture';

/**
 * Tester cases for job 005 (round 1): out-of-order / repeated events and
 * boundary values the builder's tests do not pin down.
 */
const T0 = Date.parse('2026-11-08T03:00:00.000Z');

function at(ms: number): LiveSample {
  return sampleFromStatus(healthyStatus({ collectedAt: new Date(ms).toISOString() }));
}

describe('live buffer with out-of-order events (AC3.4)', () => {
  it('a late sample inside the window is placed in time order', () => {
    let s: LiveSample[] = [];
    s = appendSample(s, at(T0));
    s = appendSample(s, at(T0 + 30_000));
    s = appendSample(s, at(T0 + 15_000));
    expect(s.map((x) => x.t)).toEqual([T0, T0 + 15_000, T0 + 30_000]);
  });

  it('a late sample older than 30 minutes is dropped at once', () => {
    let s: LiveSample[] = [appendSample([], at(T0))[0]];
    s = appendSample(s, at(T0 - 31 * 60_000));
    expect(s.map((x) => x.t)).toEqual([T0]);
  });

  it('a sample exactly 30 minutes old is kept, 1 ms more is not', () => {
    let s: LiveSample[] = [];
    s = appendSample(s, at(T0));
    s = appendSample(s, at(T0 + 30 * 60_000));
    expect(s).toHaveLength(2);
    s = appendSample(s, at(T0 + 30 * 60_000 + 1));
    expect(s.map((x) => x.t)).toEqual([T0 + 30 * 60_000, T0 + 30 * 60_000 + 1]);
  });

  it('two failed polls at the same instant leave one gap sample', () => {
    let s: LiveSample[] = [];
    s = appendSample(s, errorSample(T0));
    s = appendSample(s, errorSample(T0));
    expect(s).toHaveLength(1);
    expect(s[0].liveActive).toBeNull();
  });

  it('a snapshot with an unparsable collectedAt never yields a NaN time', () => {
    const sample = sampleFromStatus(healthyStatus({ collectedAt: 'garbage' }));
    expect(Number.isFinite(sample.t)).toBe(true);
  });
});

describe('rate limit client bounds mirror the server (AC6.1)', () => {
  it('catch-all at exactly 1 request/second is allowed, just below is not', () => {
    expect(validateRateLimit({ maxRequests: 60, windowSeconds: 60, exempt: false }, true)).toBeNull();
    expect(validateRateLimit({ maxRequests: 59, windowSeconds: 60, exempt: false }, true)).toBe(
      'catchAllSlow',
    );
  });

  it('upper bounds are inclusive', () => {
    expect(
      validateRateLimit({ maxRequests: 100_000, windowSeconds: 86_400, exempt: false }, false),
    ).toBeNull();
    expect(validateRateLimit({ maxRequests: 100_001, windowSeconds: 60, exempt: false }, false)).toBe(
      'maxRequests',
    );
  });

  it('NaN from an emptied input is invalid, and perMinute gives null, not NaN', () => {
    expect(validateRateLimit({ maxRequests: Number.NaN, windowSeconds: 60, exempt: false }, false)).toBe(
      'maxRequests',
    );
    expect(perMinute(Number.NaN, 60)).toBeNull();
    expect(perMinute(10, 0)).toBeNull();
  });
});

describe('chart formatting with hostile values (AC3.3)', () => {
  it('ratio with zero, negative or non-finite parts is "-"', () => {
    expect(formatRatio(5, 0)).toBe('-');
    expect(formatRatio(5, -1)).toBe('-');
    expect(formatRatio(Number.POSITIVE_INFINITY, 10)).toBe('-');
    expect(formatRatio(null, 10)).toBe('-');
  });

  it('a malformed bucket label renders empty instead of throwing', () => {
    expect(formatBucketTick('', 'day')).toBe('');
    expect(formatBucketTick(undefined as unknown as string, 'hour')).toBe('');
  });

  it('a range that only has nulls counts as empty', () => {
    expect(isAllEmpty([{ a: null }, { a: 0 }], ['a'])).toBe(true);
    expect(isAllEmpty([{ a: null }, { a: 1 }], ['a'])).toBe(false);
  });
});
