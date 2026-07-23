import { describe, it, expect } from 'vitest';
import {
  SERVER_TRAILING_SILENCE_MS,
  percentile,
  summarizeEndpointingSamples,
} from '@/lib/interview-slo';
import {
  END_TURN_SILENCE_MS,
  POST_FINAL_GRACE_MS,
} from '@/hooks/use-interview-session';

describe('interview SLO helpers', () => {
  it('keeps Dual-Timer identity: 900 + 200 = 1100', () => {
    expect(SERVER_TRAILING_SILENCE_MS + POST_FINAL_GRACE_MS).toBe(END_TURN_SILENCE_MS);
  });

  it('computes p50 for endpointing samples', () => {
    const summary = summarizeEndpointingSamples([
      { estimatedEosToPostMs: 2100 },
      { estimatedEosToPostMs: 1700 },
      { estimatedEosToPostMs: 1800 },
      { estimatedEosToPostMs: null },
    ]);
    expect(summary.count).toBe(3);
    expect(summary.p50).toBe(1800);
  });

  it('percentile handles edges', () => {
    expect(percentile([], 50)).toBeNull();
    expect(percentile([42], 50)).toBe(42);
    expect(percentile([1, 2, 3, 4], 50)).toBe(2.5);
  });
});
