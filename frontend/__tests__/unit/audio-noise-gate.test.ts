import { describe, expect, it } from 'vitest';
import {
  computeRmsFromTimeDomain,
  nextNoiseGateState,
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
