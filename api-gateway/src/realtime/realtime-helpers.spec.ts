import { evaluateTranscriptFinal, STT_NOISE_RE } from './transcript-final-gate';
import {
  AUDIO_ASSEMBLED_DEDUPE_TTL_MS,
  clearAssembledEmitsForSession,
  shouldEmitAudioAssembled,
} from './audio-assembled-dedupe';
import { SessionConcludingCoordinator } from './session-concluding.coordinator';

describe('evaluateTranscriptFinal', () => {
  it('suppresses STT noise and empty finals', () => {
    const coalesce = new Map<string, string>();
    expect(STT_NOISE_RE.test('yes')).toBe(true);
    expect(
      evaluateTranscriptFinal('s1', 'yes', coalesce).shouldSubmit,
    ).toBe(false);
    expect(
      evaluateTranscriptFinal('s1', '  ', coalesce).reason,
    ).toBe('empty');
  });

  it('coalesces short weak finals then submits merged text', () => {
    const coalesce = new Map<string, string>();
    const first = evaluateTranscriptFinal('s1', 'I built APIs', coalesce);
    expect(first.shouldSubmit).toBe(false);
    expect(first.reason).toBe('coalesced_short_answer');
    expect(coalesce.get('s1')).toBe('I built APIs');

    const second = evaluateTranscriptFinal(
      's1',
      'for payments at scale.',
      coalesce,
    );
    expect(second.shouldSubmit).toBe(true);
    expect(second.cleanText).toBe('I built APIs for payments at scale.');
    expect(coalesce.has('s1')).toBe(false);
  });
});

describe('shouldEmitAudioAssembled', () => {
  it('dedupes within TTL and clears per session', () => {
    const cache = new Map<string, number>();
    const now = 1_000_000;
    expect(
      shouldEmitAudioAssembled(cache, 's1', 'q1', 'path-a', { now }),
    ).toBe(true);
    expect(
      shouldEmitAudioAssembled(cache, 's1', 'q1', 'path-a', {
        now: now + 100,
      }),
    ).toBe(false);
    expect(
      shouldEmitAudioAssembled(cache, 's1', 'q1', 'path-a', {
        now: now + AUDIO_ASSEMBLED_DEDUPE_TTL_MS + 1,
      }),
    ).toBe(true);

    shouldEmitAudioAssembled(cache, 's2', 'q9', 'path-b', { now });
    clearAssembledEmitsForSession(cache, 's1');
    expect([...cache.keys()]).toEqual(['s2:q9']);
  });
});

describe('SessionConcludingCoordinator', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it('emits concluding, schedules timeout finalize, and clears pending', () => {
    const coord = new SessionConcludingCoordinator();
    const sendSessionConcluding = jest.fn();
    const requestTTS = jest.fn();
    const onFinalize = jest.fn();
    const hooks = { sendSessionConcluding, requestTTS, onFinalize };

    coord.begin('u1', 's1', 'Thanks', 5000, 'en', hooks);
    expect(sendSessionConcluding).toHaveBeenCalledWith('u1', {
      sessionId: 's1',
      message: 'Thanks',
      fallbackTtlMs: 5000,
    });
    expect(requestTTS).toHaveBeenCalledWith('u1', 's1', 'Thanks', 'en');

    jest.advanceTimersByTime(5000);
    expect(onFinalize).toHaveBeenCalledWith('u1', 's1', 'timeout');

    coord.begin('u1', 's2', 'Bye', 2000, 'en', hooks);
    expect(sendSessionConcluding.mock.calls.at(-1)?.[1].fallbackTtlMs).toBe(
      4000,
    );
    coord.clear('s2');
    jest.advanceTimersByTime(4000);
    expect(onFinalize).toHaveBeenCalledTimes(1);
  });
});
