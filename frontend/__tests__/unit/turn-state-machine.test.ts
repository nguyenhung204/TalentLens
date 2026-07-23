import { describe, it, expect } from 'vitest';
import {
  deriveTurnPhase,
  orbStateForPhase,
  shouldForwardMic,
  type TurnStateInput,
} from '@/lib/interview/turn-state-machine';

const base: TurnStateInput = {
  active: true,
  ttsPlaying: false,
  processing: false,
  recording: false,
  greeting: false,
};

describe('deriveTurnPhase', () => {
  it('prioritizes AI speaking over everything', () => {
    expect(
      deriveTurnPhase({ ...base, ttsPlaying: true, processing: true, recording: true }),
    ).toBe('ai_speaking');
  });

  it('shows thinking while processing an answer', () => {
    expect(deriveTurnPhase({ ...base, processing: true })).toBe('thinking');
  });

  it('shows greeting before ready', () => {
    expect(deriveTurnPhase({ ...base, greeting: true })).toBe('greeting');
  });

  it('listens when active and recording', () => {
    expect(deriveTurnPhase({ ...base, recording: true })).toBe('listening');
  });

  it('is idle when inactive', () => {
    expect(deriveTurnPhase({ ...base, active: false })).toBe('idle');
  });
});

describe('orbStateForPhase', () => {
  it('maps a settled greeting to the calm idle orb', () => {
    expect(orbStateForPhase('greeting')).toBe('idle');
  });
  it('maps ai_speaking to speaking', () => {
    expect(orbStateForPhase('ai_speaking')).toBe('speaking');
  });
});

describe('shouldForwardMic', () => {
  it('blocks mic while the AI is speaking or thinking', () => {
    expect(shouldForwardMic({ ...base, ttsPlaying: true })).toBe(false);
    expect(shouldForwardMic({ ...base, processing: true })).toBe(false);
  });
  it('allows mic otherwise', () => {
    expect(shouldForwardMic({ ...base, recording: true })).toBe(true);
  });
});
