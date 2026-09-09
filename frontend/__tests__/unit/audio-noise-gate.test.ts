import { describe, expect, it } from 'vitest';
import {
  computeClipFraction,
  computeRmsFromTimeDomain,
  nextNoiseGateState,
  CLIP_FRAME_FRACTION,
  NOISE_GATE_HOLD_MS,
  NOISE_GATE_THRESHOLD,
} from '@/lib/audio-noise-gate';

describe('noise gate helpers', () => {
  it('computes zero RMS for silence (128 mid-scale)', () => {
    const data = new Uint8Array(256).fill(128);
    expect(computeRmsFromTimeDomain(data)).toBe(0);
  });

  it('computes positive RMS for a loud square-ish signal', () => {
    const data = new Uint8Array(256);
    for (let i = 0; i < data.length; i++) {
      data[i] = i % 2 === 0 ? 255 : 0;
    }
    expect(computeRmsFromTimeDomain(data)).toBeGreaterThan(NOISE_GATE_THRESHOLD);
  });

  it('opens immediately when level is above threshold', () => {
    const result = nextNoiseGateState(0.1, false, 100);
    expect(result.open).toBe(true);
    expect(result.msBelowThreshold).toBe(0);
  });

  it('holds open briefly after level drops (anti-chatter)', () => {
    const mid = nextNoiseGateState(0, true, 0);
    expect(mid.open).toBe(true);
    expect(mid.msBelowThreshold).toBe(16);

    // Simulate enough frames to exceed hold
    let open = true;
    let below = 0;
    for (let i = 0; i < Math.ceil(NOISE_GATE_HOLD_MS / 16) + 1; i++) {
      const next = nextNoiseGateState(0, open, below);
      open = next.open;
      below = next.msBelowThreshold;
    }
    expect(open).toBe(false);
  });

  it('stays closed while still below threshold', () => {
    const result = nextNoiseGateState(0.001, false, 200);
    expect(result.open).toBe(false);
  });
});

describe('clip detection', () => {
  it('reports zero clip fraction for clean silence', () => {
    const data = new Uint8Array(256).fill(128);
    expect(computeClipFraction(data)).toBe(0);
  });

  it('reports zero clip fraction for normal speech below the rails', () => {
    const data = new Uint8Array(256);
    for (let i = 0; i < data.length; i++) {
      // Oscillate well within [0,255] (peaks ~ ±90 around mid → no rail hits).
      data[i] = 128 + (i % 2 === 0 ? 90 : -90);
    }
    expect(computeClipFraction(data)).toBe(0);
  });

  it('flags a fully rail-pinned (clipped) frame', () => {
    const data = new Uint8Array(256);
    for (let i = 0; i < data.length; i++) {
      data[i] = i % 2 === 0 ? 255 : 0;
    }
    expect(computeClipFraction(data)).toBe(1);
    expect(computeClipFraction(data)).toBeGreaterThanOrEqual(CLIP_FRAME_FRACTION);
  });

  it('counts only samples pinned to the rails by default', () => {
    const data = new Uint8Array(100).fill(128);
    // Only the 0 and 255 rails count; near-rail samples remain valid audio.
    data[0] = 255;
    data[1] = 254; // within default margin (2)
    data[2] = 253; // 255 - 253 = 2, still within margin
    data[3] = 0;
    expect(computeClipFraction(data)).toBeCloseTo(0.02, 5);
  });

  it('does not flag a loud-but-unclipped (hot) frame as clipping', () => {
    // ~0.9 FS never touches the rails: a hot mic that still transcribes fine
    // must not raise the clip warning (only true rail-pinning should).
    const data = new Uint8Array(256);
    for (let i = 0; i < data.length; i++) {
      data[i] = i % 2 === 0 ? 128 + 115 : 128 - 115; // ±0.9 FS, off the rails
    }
    expect(computeClipFraction(data)).toBe(0);
  });
});
