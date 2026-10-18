import { describe, expect, it } from 'vitest';
import {
  LowInputLevelDetector,
  LOW_INPUT_MIN_MS,
  LOW_INPUT_SILENCE_RESET_MS,
} from '@/lib/audio/low-input-level';
import {
  advanceMicCheck,
  INITIAL_MIC_CHECK,
  MIC_CHECK_REQUIRED_SPEECH_MS,
  type MicCheckState,
} from '@/lib/audio/mic-check';
import {
  NOISE_GATE_CLOSED_GAIN,
  NOISE_GATE_THRESHOLD,
  nextNoiseGateState,
} from '@/lib/audio-noise-gate';

const QUIET = 0.006; // ≈ −44 dBFS soft speech
const NORMAL = 0.08;
const SILENCE = 0.001;

function feed(detector: LowInputLevelDetector, rms: number, ms: number, step = 100) {
  const transitions = [];
  for (let t = 0; t < ms; t += step) {
    const result = detector.update(rms, step);
    if (result) transitions.push(result);
  }
  return transitions;
}

describe('noise gate threshold (audit fix #5)', () => {
  it('sits around −42 dBFS and keeps a softer closed gain', () => {
    expect(20 * Math.log10(NOISE_GATE_THRESHOLD)).toBeCloseTo(-42, 0);
    expect(NOISE_GATE_CLOSED_GAIN).toBeGreaterThan(0.02);
  });

  it('opens for soft speech at −40 dBFS that the old 0.02 threshold rejected', () => {
    const soft = 0.01;
    expect(nextNoiseGateState(soft, false, 0).open).toBe(true);
    expect(nextNoiseGateState(soft, false, 0, 0.02).open).toBe(false);
  });
});

describe('LowInputLevelDetector', () => {
  it('fires after 8 s of quiet speech, tolerating short pauses', () => {
    const detector = new LowInputLevelDetector();
    expect(feed(detector, QUIET, 4_000)).toEqual([]);
    expect(feed(detector, SILENCE, 1_500)).toEqual([]); // pause between sentences
    const transitions = feed(detector, QUIET, LOW_INPUT_MIN_MS - 4_000 + 100);
    expect(transitions).toEqual([{ kind: 'start', durationMs: LOW_INPUT_MIN_MS }]);
    expect(detector.isActive).toBe(true);
  });

  it('does not fire for a normal speaker or for silence', () => {
    const normal = new LowInputLevelDetector();
    expect(feed(normal, NORMAL, 20_000)).toEqual([]);
    const silent = new LowInputLevelDetector();
    expect(feed(silent, SILENCE, 20_000)).toEqual([]);
  });

  it('a long silence resets the accumulated quiet time', () => {
    const detector = new LowInputLevelDetector();
    feed(detector, QUIET, 6_000);
    feed(detector, SILENCE, LOW_INPUT_SILENCE_RESET_MS);
    expect(feed(detector, QUIET, 6_000)).toEqual([]);
  });

  it('ends the episode on sustained normal speech or reset()', () => {
    const detector = new LowInputLevelDetector();
    feed(detector, QUIET, LOW_INPUT_MIN_MS);
    const ended = feed(detector, NORMAL, 2_000);
    expect(ended).toHaveLength(1);
    expect(ended[0]?.kind).toBe('end');

    feed(detector, QUIET, LOW_INPUT_MIN_MS);
    expect(detector.reset()?.kind).toBe('end');
    expect(detector.reset()).toBeNull();
  });
});

describe('mic check (device check minimum level)', () => {
  function run(state: MicCheckState, rms: number, ms: number) {
    let s = state;
    for (let t = 0; t < ms; t += 50) s = advanceMicCheck(s, rms, 50);
    return s;
  }

  it('does not pass when the mic is merely open (silence)', () => {
    expect(run(INITIAL_MIC_CHECK, SILENCE, 10_000).phase).toBe('listening');
  });

  it('hints "too quiet" for soft speech and passes after enough clear speech', () => {
    expect(run(INITIAL_MIC_CHECK, QUIET, 2_500).phase).toBe('too_quiet');
    const passed = run(INITIAL_MIC_CHECK, NORMAL, MIC_CHECK_REQUIRED_SPEECH_MS);
    expect(passed.phase).toBe('passed');
  });
});
