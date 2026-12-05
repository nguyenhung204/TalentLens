/**
 * Job 007 — real useInterviewSession hook (endpointing + answer submit + socket
 * handlers all real) driven through pause → resume cycles. Only the browser
 * boundary is faked: socket, recorder, TTS player, HTTP api.
 *
 * All timeouts below are hard numbers on purpose (never the code's constants),
 * so a changed constant cannot make a test pass vacuously.
 */
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Handler = (...args: unknown[]) => void;

const socketHandlers = new Map<string, Handler[]>();
const socketEmit = vi.fn();
const socketEmitWithAck = vi.fn(async (..._args: unknown[]) => ({
  acknowledged: true,
  flushed: false,
  replayed: 'none',
}));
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
  audioLevelSource: { subscribe: () => () => undefined, getSnapshot: () => 0, getLevel: () => 0 },
  isClipping: false,
  audioInputs: [],
  selectedDeviceId: null,
};
vi.mock('@/hooks/use-audio-recorder', () => ({ useAudioRecorder: () => recorder }));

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

const submitInterviewAnswer = vi.fn(async (..._args: unknown[]) => ({}));
vi.mock('@/features/interviews/api', () => ({
  getAnswerSubmissionRecovery: vi.fn(async () => null),
  submitInterviewAnswer: (...args: unknown[]) => submitInterviewAnswer(...args),
}));
vi.mock('@/components/toast-stack', () => ({ showToast: vi.fn() }));
vi.mock('@/lib/i18n', () => ({
  useI18n: () => ({ t: (key: string) => key }),
  translate: (_locale: string, key: string) => key,
}));

import { useInterviewSession } from '@/hooks/use-interview-session';
import { useInterviewSessionStore } from '@/stores/interview-session-store';

function fire(event: string, payload: unknown) {
  (socketHandlers.get(event) ?? []).forEach((handler) => handler(payload));
}

const question = {
  questionId: 'q-1',
  turnId: 's-1:T1',
  questionText: 'Tell me about a project you led.',
  topic: 'technical',
};

const SHORT_SPEECH = 'Hello, nghe tôi nói không?';

function setup() {
  const hook = renderHook(
    ({ active }: { active: boolean }) =>
      useInterviewSession({ sessionId: 's-1', autoStartMic: active }),
    { initialProps: { active: true } },
  );
  act(() => fire('session:question', question));
  return hook;
}

type Hook = ReturnType<typeof setup>;

/** What the room shell does on a proctor / server interrupt. */
function pauseRoom(hook: Hook) {
  act(() => {
    hook.result.current.pauseIncomingAudio();
    hook.rerender({ active: false });
    fire('session:interrupted', { sessionId: 's-1', reasons: ['fullscreen_exit'] });
  });
}

/** What the room shell does on Continue → fullscreen → gate active. */
async function resumeRoom(hook: Hook) {
  await act(async () => {
    fire('session:resumed', { sessionId: 's-1' });
    hook.result.current.resumeIncomingAudio();
    hook.rerender({ active: true });
    await vi.advanceTimersByTimeAsync(0);
  });
}

async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

function noAnswerEmits() {
  return socketEmit.mock.calls.filter(([event]) => event === 'session:no_answer');
}

describe('room pause → resume (real hook)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    socketHandlers.clear();
    vi.clearAllMocks();
    useInterviewSessionStore.getState().reset();
    window.sessionStorage.clear();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('R-44a submits short speech with Finish after pause→resume (no re-ask)', async () => {
    const hook = setup();
    pauseRoom(hook);
    await resumeRoom(hook);

    act(() => fire('transcript:partial', { turnId: 's-1:T1', text: SHORT_SPEECH }));
    await act(async () => {
      void hook.result.current.submitCurrentAnswer();
      await vi.advanceTimersByTimeAsync(4_000);
    });

    expect(submitInterviewAnswer).toHaveBeenCalledTimes(1);
    expect(submitInterviewAnswer).toHaveBeenCalledWith(
      expect.objectContaining({ answerText: SHORT_SPEECH, turnId: 's-1:T1' }),
    );
  });

  it('R-44a (twice) submits short speech with Finish after two pause→resume cycles', async () => {
    const hook = setup();
    pauseRoom(hook);
    await resumeRoom(hook);
    pauseRoom(hook);
    await resumeRoom(hook);

    act(() => fire('transcript:partial', { turnId: 's-1:T1', text: SHORT_SPEECH }));
    await act(async () => {
      void hook.result.current.submitCurrentAnswer();
      await vi.advanceTimersByTimeAsync(4_000);
    });

    expect(submitInterviewAnswer).toHaveBeenCalledTimes(1);
    expect(submitInterviewAnswer).toHaveBeenCalledWith(
      expect.objectContaining({ answerText: SHORT_SPEECH }),
    );
  });

  it('R-44b arms the silence timer after pause→resume', async () => {
    const hook = setup();
    pauseRoom(hook);
    await resumeRoom(hook);
    expect(noAnswerEmits()).toHaveLength(0);

    await advance(16_000);

    expect(noAnswerEmits()).toHaveLength(1);
    expect(noAnswerEmits()[0][1]).toMatchObject({ turnId: 's-1:T1' });
  });

  it('R-15 short coalesced speech then silence still ends the turn', async () => {
    const hook = setup();
    pauseRoom(hook);
    await resumeRoom(hook);

    // The gateway holds the short final back, so the client only ever sees a
    // short partial. It must not leave the room silent forever.
    act(() => fire('transcript:partial', { turnId: 's-1:T1', text: SHORT_SPEECH }));
    await advance(16_000);

    expect(noAnswerEmits()).toHaveLength(1);
  });

  it('R-12 Finish works again after turn_processed failed', async () => {
    const hook = setup();
    const speak = (text: string) =>
      act(() => fire('transcript:final', { turnId: 's-1:T1', text }));
    const finish = async () => {
      await act(async () => {
        void hook.result.current.submitCurrentAnswer();
        await vi.advanceTimersByTimeAsync(10);
      });
    };

    speak('Tôi đã dùng React trong ba năm qua');
    await finish();
    expect(submitInterviewAnswer).toHaveBeenCalledTimes(1);
    const first = submitInterviewAnswer.mock.calls[0][0] as { submissionId: string };

    act(() =>
      fire('session:turn_processed', {
        sessionId: 's-1',
        submissionId: first.submissionId,
        status: 'failed',
      }),
    );

    speak('Tôi đã dùng React trong ba năm qua thật sự');
    await finish();
    expect(submitInterviewAnswer).toHaveBeenCalledTimes(2);
  });
});
