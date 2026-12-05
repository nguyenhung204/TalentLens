/**
 * Voice-first help in the live room: a spoken "nhắc lại câu hỏi" / "let me
 * think" is handed to the workflow at once, a spoken hold pauses the silence
 * timer, and a replayed question restarts the silence count.
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Handler = (...args: unknown[]) => void;

const socketHandlers = new Map<string, Handler[]>();
const socketEmit = vi.fn();
const socketEmitWithAck = vi.fn<(...args: unknown[]) => Promise<unknown>>(
  async () => ({ acknowledged: true }),
);
const fakeSocket = {
  emit: socketEmit,
  emitAudio: vi.fn(() => true),
  emitWithAck: socketEmitWithAck,
  on: (event: string, handler: Handler) => {
    socketHandlers.set(event, [...(socketHandlers.get(event) ?? []), handler]);
  },
  off: (event: string, handler: Handler) => {
    socketHandlers.set(
      event,
      (socketHandlers.get(event) ?? []).filter((h) => h !== handler),
    );
  },
};
vi.mock('@/hooks/use-socket', () => ({ useSocket: () => fakeSocket }));

const recorder = {
  startRecording: vi.fn(async () => undefined),
  stopRecording: vi.fn(),
  pauseSending: vi.fn(),
  resumeSending: vi.fn(),
  restartSegment: vi.fn(),
  setAudioInputDevice: vi.fn(async () => true),
  isRecording: false,
  permissionDenied: false,
  audioLevelSource: { subscribe: () => () => undefined, getSnapshot: () => 0 },
  isClipping: false,
  audioInputs: [],
  selectedDeviceId: null,
};
vi.mock('@/hooks/use-audio-recorder', () => ({
  useAudioRecorder: () => recorder,
}));

const tts = {
  enqueueChunk: vi.fn(),
  beginStream: vi.fn(),
  markStreamEnded: vi.fn(),
  isPlaying: false,
  unlockAudio: vi.fn(),
  stopPlayback: vi.fn(),
  suspendPlayback: vi.fn(),
  resumePlayback: vi.fn(),
};
vi.mock('@/hooks/use-tts-player', () => ({ useTTSPlayer: () => tts }));
vi.mock('@/hooks/use-flow-control', () => ({ useFlowControl: () => undefined }));

const api = vi.hoisted(() => ({
  getAnswerSubmissionRecovery: vi.fn<(...args: unknown[]) => Promise<unknown>>(
    async () => null,
  ),
  submitInterviewAnswer: vi.fn<(...args: unknown[]) => Promise<unknown>>(
    async () => ({}),
  ),
}));
vi.mock('@/features/interviews/api', () => api);
vi.mock('@/components/toast-stack', () => ({ showToast: vi.fn() }));
vi.mock('@/lib/i18n', () => ({
  useI18n: () => ({ t: (key: string) => key }),
  translate: (_locale: string, key: string) => key,
}));

import { useInterviewSession } from '@/hooks/use-interview-session';
import { useInterviewSessionStore } from '@/stores/interview-session-store';
import { EXTRA_THINK_TIME_MS, NO_SPEECH_SILENCE_MS } from '@/lib/interview/timing';
import { matchVoiceIntent } from '@/lib/interview/voice-intent';
import { clearThinkHold, voiceIntentTurnKind } from '@/lib/interview/think-time';

const SESSION = 's-1';
const LONG_ANSWER = 'I led a team of five engineers to rebuild the billing pipeline';

function fire(event: string, payload?: unknown) {
  (socketHandlers.get(event) ?? []).forEach((handler) => handler(payload));
}

function emitted(event: string) {
  return socketEmit.mock.calls.filter(([name]) => name === event);
}

const mainQuestion = {
  questionId: 'q-1',
  turnId: 'turn-1',
  questionText: 'Tell me about a project you led.',
  topic: 'technical',
};

interface VoiceIntentCase {
  text: string;
  intent: string;
  residual: string;
}

const vectors = (
  JSON.parse(
    readFileSync(
      join(
        __dirname,
        '../../../workflow-service/internal/workflow/testdata/voice_intent_cases.json',
      ),
      'utf8',
    ),
  ) as { cases: VoiceIntentCase[] }
).cases;

describe('matchVoiceIntent (shared vectors with workflow + gateway)', () => {
  it('has the shared set', () => {
    expect(vectors.length).toBeGreaterThanOrEqual(30);
  });
  it.each(vectors.map((c) => [c.text, c] as const))('%s', (_text, c) => {
    expect(matchVoiceIntent(c.text)).toEqual({ intent: c.intent, residual: c.residual });
  });
});

describe('voiceIntentTurnKind', () => {
  it('reads the workflow turn id suffix', () => {
    expect(voiceIntentTurnKind('q-1-repeat-2')).toBe('repeat');
    expect(voiceIntentTurnKind('q-1-hold-1')).toBe('hold');
    expect(voiceIntentTurnKind('q-1-meta-1')).toBeNull();
    expect(voiceIntentTurnKind('q-1')).toBeNull();
  });
});

describe('spoken repeat / hold in the room', () => {
  beforeEach(() => {
    socketHandlers.clear();
    vi.clearAllMocks();
    clearThinkHold();
    api.getAnswerSubmissionRecovery.mockImplementation(async () => null);
    api.submitInterviewAnswer.mockImplementation(async () => ({}));
    socketEmitWithAck.mockImplementation(async () => ({ acknowledged: true }));
    useInterviewSessionStore.getState().reset();
    window.sessionStorage.clear();
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
  });

  afterEach(() => {
    clearThinkHold();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  // R-17 spoken repeat request is submitted at once as a voice intent
  it('submits a short spoken repeat request at once (no "Finish" click)', () => {
    renderHook(() => useInterviewSession({ sessionId: SESSION, autoStartMic: true }));
    act(() => fire('session:question', mainQuestion));
    act(() => fire('transcript:final', { turnId: 'turn-1', text: 'Nhắc lại câu hỏi' }));
    expect(api.submitInterviewAnswer).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: SESSION,
        questionId: 'q-1',
        turnId: 'turn-1',
        answerText: 'Nhắc lại câu hỏi',
      }),
    );
    expect(useInterviewSessionStore.getState().isProcessing).toBe(true);
  });

  it('keeps the partial answer spoken before the request', () => {
    renderHook(() => useInterviewSession({ sessionId: SESSION, autoStartMic: true }));
    act(() => fire('session:question', mainQuestion));
    act(() => fire('transcript:final', { turnId: 'turn-1', text: LONG_ANSWER }));
    expect(api.submitInterviewAnswer).not.toHaveBeenCalled();
    act(() =>
      fire('transcript:final', {
        turnId: 'turn-1',
        text: 'Sorry, could you repeat the question?',
      }),
    );
    expect(api.submitInterviewAnswer).toHaveBeenCalledWith(
      expect.objectContaining({
        answerText: `${LONG_ANSWER} Sorry, could you repeat the question?`,
      }),
    );
  });

  // R-18 spoken "give me a moment" request becomes a hold turn
  it('submits a spoken hold request at once', () => {
    renderHook(() => useInterviewSession({ sessionId: SESSION, autoStartMic: true }));
    act(() => fire('session:question', mainQuestion));
    act(() => fire('transcript:final', { turnId: 'turn-1', text: 'Let me think.' }));
    expect(api.submitInterviewAnswer).toHaveBeenCalledWith(
      expect.objectContaining({ answerText: 'Let me think.' }),
    );
  });

  // R-20 a long answer containing the phrase is not hijacked as an intent
  it('never auto-posts a real answer that mentions "nhắc lại câu hỏi"', () => {
    vi.useFakeTimers();
    renderHook(() => useInterviewSession({ sessionId: SESSION, autoStartMic: true }));
    act(() => fire('session:question', mainQuestion));
    act(() =>
      fire('transcript:final', {
        turnId: 'turn-1',
        text: 'Tôi sẽ nhắc lại câu hỏi của khách hàng để xác nhận yêu cầu trước khi làm.',
      }),
    );
    act(() => vi.advanceTimersByTime(10_000));
    expect(api.submitInterviewAnswer).not.toHaveBeenCalled();
  });

  it('R-18 a hold turn pauses the silence timer for the hold window', () => {
    vi.useFakeTimers();
    renderHook(() => useInterviewSession({ sessionId: SESSION, autoStartMic: true }));
    act(() => fire('session:question', mainQuestion));
    act(() =>
      fire('session:question', {
        questionId: 'q-1-hold-1',
        turnId: 'turn-2',
        questionText: 'Dĩ nhiên, bạn cứ thong thả nhé.',
        topic: 'meta',
      }),
    );
    act(() => vi.advanceTimersByTime(NO_SPEECH_SILENCE_MS + 10));
    expect(emitted('session:no_answer')).toHaveLength(0);
    act(() => vi.advanceTimersByTime(EXTRA_THINK_TIME_MS));
    expect(emitted('session:no_answer')).toEqual([
      ['session:no_answer', { questionId: 'q-1', turnId: 'turn-2', questionIndex: 1 }],
    ]);
  });

  it('R-14 silence sends no_answer at most 3 times per main question, a replay restarts the count', () => {
    vi.useFakeTimers();
    renderHook(() => useInterviewSession({ sessionId: SESSION, autoStartMic: true }));
    act(() => fire('session:question', mainQuestion));
    const nudge = (turn: number) =>
      fire('session:question', {
        questionId: `q-1-encourage-${turn}`,
        turnId: `turn-${turn}`,
        questionText: 'Take your time.',
        topic: 'encourage',
      });
    for (let turn = 2; turn <= 4; turn += 1) {
      act(() => vi.advanceTimersByTime(NO_SPEECH_SILENCE_MS + 10));
      act(() => nudge(turn));
    }
    expect(emitted('session:no_answer')).toHaveLength(3);
    act(() => vi.advanceTimersByTime(NO_SPEECH_SILENCE_MS + 10));
    expect(emitted('session:no_answer')).toHaveLength(3); // client cap reached

    act(() =>
      fire('session:question', {
        questionId: 'q-1-repeat-1',
        turnId: 'turn-5',
        questionText: 'Sure, here it is again: Tell me about a project you led.',
        topic: 'meta',
      }),
    );
    act(() => vi.advanceTimersByTime(NO_SPEECH_SILENCE_MS + 10));
    expect(emitted('session:no_answer')).toHaveLength(4);
  });
});

describe('question counter', () => {
  it('a meta (repeat / hold) turn does not advance "Question N"', () => {
    const store = useInterviewSessionStore.getState();
    store.reset();
    store.addQuestion({ ...mainQuestion, receivedAt: 1 });
    store.addQuestion({
      questionId: 'q-1-repeat-1',
      turnId: 'turn-2',
      questionText: 'Sure, here it is again: Tell me about a project you led.',
      topic: 'meta',
      receivedAt: 2,
    });
    expect(useInterviewSessionStore.getState().currentQuestionIndex).toBe(1);
  });
});
