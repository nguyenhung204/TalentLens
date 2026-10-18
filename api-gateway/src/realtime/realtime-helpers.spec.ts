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
    expect(STT_NOISE_RE.test('thank you.')).toBe(true);
    expect(evaluateTranscriptFinal('s1', '...', coalesce).reason).toBe('noise');
    expect(evaluateTranscriptFinal('s1', '*music*', coalesce).reason).toBe(
      'noise',
    );
    expect(evaluateTranscriptFinal('s1', 'ờ', coalesce).reason).toBe('noise');
    expect(evaluateTranscriptFinal('s1', '  ', coalesce).reason).toBe('empty');
  });

  it('submits complete short answers instead of dropping them (R4-T2)', () => {
    for (const answer of [
      'yes',
      'No.',
      'có',
      'Không',
      'dạ',
      'vâng',
      '5',
      '12',
    ]) {
      const coalesce = new Map<string, string>();
      const result = evaluateTranscriptFinal('s1', answer, coalesce);
      expect({ answer, submit: result.shouldSubmit }).toEqual({
        answer,
        submit: true,
      });
      expect(result.cleanText).toBe(answer);
      expect(STT_NOISE_RE.test(answer)).toBe(false);
    }
  });

  it('coalesces short weak finals then submits merged text', () => {
    const coalesce = new Map<string, string>();
    const first = evaluateTranscriptFinal('s1', 'I built APIs', coalesce);
    expect(first.shouldSubmit).toBe(false);
    expect(first.reason).toBe('coalesced_short_answer');
    expect(coalesce.get('s1')).toBe('I built APIs');

    const second = evaluateTranscriptFinal(
      's1',
      'for payments at scale across our backend services.',
      coalesce,
    );
    expect(second.shouldSubmit).toBe(true);
    expect(second.cleanText).toBe(
      'I built APIs for payments at scale across our backend services.',
    );
    expect(coalesce.has('s1')).toBe(false);
  });

  it('submits short tech acronyms immediately without coalescing', () => {
    const coalesce = new Map<string, string>();
    const epr = evaluateTranscriptFinal('s1', 'EPR', coalesce);
    expect(epr.shouldSubmit).toBe(true);
    expect(epr.cleanText).toBe('EPR');
    expect(coalesce.has('s1')).toBe(false);

    const sql = evaluateTranscriptFinal('s2', 'SQL', coalesce);
    expect(sql.shouldSubmit).toBe(true);
    expect(sql.cleanText).toBe('SQL');
  });

  it('still coalesces weak short phrases like "I built"', () => {
    const coalesce = new Map<string, string>();
    const weak = evaluateTranscriptFinal('s1', 'I built', coalesce);
    expect(weak.shouldSubmit).toBe(false);
    expect(weak.reason).toBe('coalesced_short_answer');
  });
});

describe('shouldEmitAudioAssembled', () => {
  it('dedupes within TTL and clears per session', () => {
    const cache = new Map<string, number>();
    const now = 1_000_000;
    expect(shouldEmitAudioAssembled(cache, 's1', 'q1', 'path-a', { now })).toBe(
      true,
    );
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
    expect(requestTTS).toHaveBeenCalledWith('u1', 's1', 'Thanks', 'en', '');

    // The coordinator intentionally grants the error path a generous 10s
    // budget so a slow VieNeu stream cannot truncate its closing sentence.
    jest.advanceTimersByTime(10000);
    expect(onFinalize).toHaveBeenCalledWith('u1', 's1', 'timeout');

    coord.begin('u1', 's1', 'Thanks', 5000, 'en', hooks);
    expect(requestTTS).toHaveBeenCalledTimes(1);

    coord.begin('u1', 's2', 'Bye', 2000, 'en', hooks);
    expect(sendSessionConcluding.mock.calls.at(-1)?.[1].fallbackTtlMs).toBe(
      4000,
    );
    coord.clear('s2');
    jest.advanceTimersByTime(4000);
    expect(onFinalize).toHaveBeenCalledTimes(1);
  });
});
