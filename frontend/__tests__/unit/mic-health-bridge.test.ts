import { describe, expect, it } from 'vitest';
import { micHealthToSignal } from '@/lib/proctoring/mic-health-bridge';

describe('micHealthToSignal', () => {
  it('backdates a low-input episode start by the quiet duration', () => {
    expect(
      micHealthToSignal({ type: 'low_input_level', phase: 'start', atMs: 20_000, durationMs: 8_000 }, 2),
    ).toEqual({ signal: 'low_input_level', phase: 'start', atWallMs: 12_000, questionIndex: 2 });
  });

  it('closes a low-input episode at the event time', () => {
    expect(
      micHealthToSignal({ type: 'low_input_level', phase: 'end', atMs: 30_000, durationMs: 18_000 }),
    ).toMatchObject({ phase: 'end', atWallMs: 30_000 });
  });

  it('maps mute and ended, ignores recovery events', () => {
    expect(micHealthToSignal({ type: 'mic_muted', phase: 'start', atMs: 5, durationMs: 0 })).toMatchObject({
      signal: 'mic_muted',
      phase: 'start',
    });
    expect(micHealthToSignal({ type: 'mic_ended', atMs: 9 })).toMatchObject({ signal: 'mic_ended', phase: 'start' });
    expect(micHealthToSignal({ type: 'mic_recovered', atMs: 9, gapMs: 100 })).toBeNull();
    expect(micHealthToSignal({ type: 'mic_recover_failed', atMs: 9 })).toBeNull();
  });
});
