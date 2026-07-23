import { describe, expect, it } from 'vitest';
import {
  computeGaplessStart,
  nextScheduledEnd,
} from '@/lib/tts-gapless-schedule';

describe('tts-gapless-schedule', () => {
  it('locks the next chunk to the previous scheduled end', () => {
    expect(computeGaplessStart(1.0, 2.5)).toBe(2.5);
  });

  it('starts immediately when the clock is already past the prior end', () => {
    expect(computeGaplessStart(3.2, 2.5)).toBe(3.2);
  });

  it('advances scheduledEnd by buffer duration', () => {
    expect(nextScheduledEnd(2.5, 1.25)).toBe(3.75);
  });

  it('chains two sentences without a gap on the timeline', () => {
    const t0 = 10;
    const d0 = 1.2;
    const d1 = 0.8;
    const start0 = computeGaplessStart(t0, 0);
    const end0 = nextScheduledEnd(start0, d0);
    const start1 = computeGaplessStart(t0 + 0.05, end0);
    const end1 = nextScheduledEnd(start1, d1);
    expect(start0).toBe(t0);
    expect(start1).toBe(end0);
    expect(end1 - start0).toBeCloseTo(d0 + d1);
  });
});
