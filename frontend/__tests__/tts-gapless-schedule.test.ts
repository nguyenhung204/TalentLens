import { describe, expect, it } from 'vitest';
import {
  TTS_FIRST_PACK_HOLD_SEC,
  TTS_OUTPUT_GAIN,
  computeGaplessStart,
  gainChainPeak,
  nextScheduledEnd,
  planTailFade,
  resolveOutputGain,
  shouldStartPlayback,
  simulateStreamPlayback,
} from '@/lib/tts-gapless-schedule';

/** Arrival trace for packs produced at `rtf` seconds of compute per second. */
function trace(packSeconds: number[], rtf: number) {
  let cumulative = 0;
  return packSeconds.map((durationSec) => {
    cumulative += durationSec;
    return { arrivalSec: cumulative * rtf, durationSec };
  });
}

describe('tts gain chain', () => {
  it('never lifts a full-scale server pack above 1.0', () => {
    expect(TTS_OUTPUT_GAIN).toBeLessThanOrEqual(1);
    expect(gainChainPeak(1.0, TTS_OUTPUT_GAIN)).toBeLessThanOrEqual(1);
    // The former 1.35 boost is clamped instead of clipping.
    expect(gainChainPeak(0.88, 1.35)).toBeLessThanOrEqual(1);
    expect(gainChainPeak(1.0, 1.35)).toBe(1);
  });

  it('falls back to the safe gain for invalid input', () => {
    expect(resolveOutputGain(Number.NaN)).toBe(TTS_OUTPUT_GAIN);
    expect(resolveOutputGain(-2)).toBe(TTS_OUTPUT_GAIN);
    expect(resolveOutputGain(0.5)).toBe(0.5);
  });
});

describe('first-seam prebuffer', () => {
  it('pack 0.8s + pack 1.5s arriving at 2.3*RTF (RTF 0.6) plays with 0 underruns', () => {
    const packets = trace([0.8, 1.5], 0.6); // arrivals 0.48 s and 1.38 s
    expect(packets[1]!.arrivalSec).toBeCloseTo(1.38);
    const result = simulateStreamPlayback(packets);
    expect(result.underruns).toBe(0);
    expect(result.startSec).toBeCloseTo(0.48 + TTS_FIRST_PACK_HOLD_SEC);
  });

  it('the same trace underran without the first-pack hold', () => {
    const result = simulateStreamPlayback(trace([0.8, 1.5], 0.6), { holdSec: 0 });
    expect(result.underruns).toBe(1);
  });

  it('ramped server cadence (0.8, 0.8, 1.5...) stays clean up to RTF 0.7', () => {
    for (const rtf of [0.3, 0.5, 0.6, 0.7]) {
      const result = simulateStreamPlayback(trace([0.8, 0.8, 1.5, 1.5, 1.5, 0.9], rtf));
      expect(result.underruns, `rtf=${rtf}`).toBe(0);
    }
  });

  it('starts at once when the stream already closed (short reply)', () => {
    expect(
      shouldStartPlayback({
        bufferedSec: 0.3,
        targetSec: 0.6,
        streamOpen: false,
        nowMs: 0,
        deadlineMs: 1000,
        holdUntilMs: 150,
      }),
    ).toBe(true);
  });

  it('the prime deadline wins over the hold and target', () => {
    expect(
      shouldStartPlayback({
        bufferedSec: 0.1,
        targetSec: 0.6,
        streamOpen: true,
        nowMs: 1000,
        deadlineMs: 1000,
        holdUntilMs: 150,
      }),
    ).toBe(true);
  });
});

describe('planTailFade', () => {
  it('cancels an armed tail fade only while it is safely in the future', () => {
    expect(planTailFade(1.0, 1.5)).toBe('cancel');
    expect(planTailFade(1.49, 1.5)).toBe('commit');
    expect(planTailFade(2.0, 1.5)).toBe('commit');
  });
});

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
