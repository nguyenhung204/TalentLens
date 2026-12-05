/**
 * Job 007 (part 2: resume_ready retries and the proctor-pause latch) — real useInterviewSession hook (endpointing + answer submit + socket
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

const ACK_OK = { acknowledged: true, flushed: false, replayed: 'none' };
const resumeReadyCalls = () =>
  socketEmitWithAck.mock.calls.filter(([event]) => event === 'session:resume_ready');

describe('room resume latch (real hook)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    socketHandlers.clear();
    vi.clearAllMocks();
    socketEmitWithAck.mockImplementation(async () => ACK_OK);
    useInterviewSessionStore.getState().reset();
    window.sessionStorage.clear();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('R-35 resume_ready is retried until acked, at most three attempts', async () => {
    socketEmitWithAck.mockImplementation(async (...args: unknown[]) =>
      args[0] === 'session:resume_ready'
        ? ({ acknowledged: false } as unknown as typeof ACK_OK)
        : ACK_OK,
    );
    const hook = setup();
    pauseRoom(hook);
    await resumeRoom(hook);
    expect(resumeReadyCalls()).toHaveLength(1);
    await advance(2_100);
    expect(resumeReadyCalls()).toHaveLength(2);
    await advance(2_100);
    expect(resumeReadyCalls()).toHaveLength(3);
    await advance(10_000);
    expect(resumeReadyCalls()).toHaveLength(3);
  });

  it('R-35 an acked resume_ready is sent exactly once', async () => {
    const hook = setup();
    pauseRoom(hook);
    await resumeRoom(hook);
    await advance(10_000);
    expect(resumeReadyCalls()).toHaveLength(1);
  });

  it('R-35 (proctorPausedRef) a server resume behind a closed gate drops audio until the room is active', async () => {
    const hook = setup();
    pauseRoom(hook);
    act(() => fire('session:resumed', { sessionId: 's-1' }));
    act(() => fire('audio:response', new ArrayBuffer(2)));
    expect(tts.enqueueChunk).not.toHaveBeenCalled();

    await act(async () => {
      hook.rerender({ active: true });
      await vi.advanceTimersByTimeAsync(0);
    });
    act(() => fire('audio:response', new ArrayBuffer(2)));
    expect(tts.enqueueChunk).toHaveBeenCalledTimes(1);
  });

  it('R-53 (proctorPausedRef) a pause during concluding never reopens the turn on activation', async () => {
    const hook = setup();
    act(() => fire('session:concluding', { questionId: 'closing-1' }));
    pauseRoom(hook);
    await resumeRoom(hook);
    await advance(20_000);
    expect(resumeReadyCalls()).toHaveLength(0);
    expect(noAnswerEmits()).toHaveLength(0);
  });

  it('R-34 (proctorPausedRef) an idle pause followed by Continue lowers the latch on activation only', async () => {
    const hook = setup();
    act(() => {
      fire('session:interrupted', { sessionId: 's-1', reasons: ['idle_timeout'] });
      hook.rerender({ active: false });
    });
    act(() => fire('audio:response', new ArrayBuffer(2)));
    expect(tts.enqueueChunk).not.toHaveBeenCalled();
    await resumeRoom(hook);
    act(() => fire('audio:response', new ArrayBuffer(2)));
    expect(tts.enqueueChunk).toHaveBeenCalledTimes(1);
    await advance(16_000);
    expect(noAnswerEmits()).toHaveLength(1);
  });
});
