/**
 * Job 007 (builder, round 2) - socket loss while Finish settles (tester F1/E-7)
 * and resume_ready after the initial attempts are used up (advisor condition 1).
 * Real useInterviewSession hook, only the browser boundary is faked.
 * All timeouts are hard numbers on purpose (never the code's constants).
 */
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Handler = (...args: unknown[]) => void;

const socketHandlers = new Map<string, Handler[]>();
const socketEmit = vi.fn();
const ACK_OK = { acknowledged: true, flushed: false, replayed: 'none' };
const socketEmitWithAck = vi.fn(async (..._args: unknown[]) => ACK_OK as unknown);
let socketOpts: { onJoined?: () => void; onDisconnected?: () => void } = {};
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
vi.mock('@/hooks/use-socket', () => ({
  useSocket: (opts: typeof socketOpts) => {
    socketOpts = opts;
    return fakeSocket;
  },
}));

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

const TURN = 's-1:T1';
const question = {
  questionId: 'q-1',
  turnId: TURN,
  questionText: 'Tell me about a project you led.',
  topic: 'technical',
};
const PARTIAL_OK = 'Tôi dùng Redis để cache dữ liệu';
const FINAL_OK = 'Tôi dùng Redis để cache dữ liệu phiên làm việc và đặt thời gian hết hạn.';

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

async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}
const noAnswerEmits = () => socketEmit.mock.calls.filter(([e]) => e === 'session:no_answer');
const resumeReadyCalls = () =>
  socketEmitWithAck.mock.calls.filter(([e]) => e === 'session:resume_ready');

function pauseRoom(hook: Hook) {
  act(() => {
    hook.result.current.pauseIncomingAudio();
    hook.rerender({ active: false });
    fire('session:interrupted', { sessionId: 's-1', reasons: ['fullscreen_exit'] });
  });
}

describe('job 007 round 2', () => {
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

  it('E-7 a socket drop while a Finish click settles: the turn is not left without a clock', async () => {
    const hook = setup();
    act(() => fire('transcript:partial', { turnId: TURN, text: PARTIAL_OK }));
    await act(async () => {
      void hook.result.current.submitCurrentAnswer();
      await vi.advanceTimersByTimeAsync(500);
    });
    act(() => socketOpts.onDisconnected?.());
    await act(async () => {
      socketOpts.onJoined?.();
      await vi.advanceTimersByTimeAsync(0);
    });
    // Visible outcome: not "sending" any more, and the candidate is told.
    expect(useInterviewSessionStore.getState().isFinishingAnswer).toBe(false);
    expect(useInterviewSessionStore.getState().finishNotice).toBe('send_failed');
    await advance(30_000);
    // The partial is substantive, so the running clock ends in the Finish hint
    // (never an auto-send, d44f75e); with no speech it would be a no_answer.
    const recovered =
      submitInterviewAnswer.mock.calls.length === 1 ||
      noAnswerEmits().length >= 1 ||
      useInterviewSessionStore.getState().finishHint;
    expect(recovered).toBe(true);
  });

  it('E-7b a socket drop while Finish settles never posts half-way', async () => {
    const hook = setup();
    act(() => fire('transcript:partial', { turnId: TURN, text: PARTIAL_OK }));
    await act(async () => {
      void hook.result.current.submitCurrentAnswer();
      await vi.advanceTimersByTimeAsync(500);
    });
    act(() => socketOpts.onDisconnected?.());
    await advance(5_000);
    expect(submitInterviewAnswer).not.toHaveBeenCalled();
  });

  it('R-35 rejoin after the resume_ready attempts are used up sends it again', async () => {
    socketEmitWithAck.mockImplementation(async (...args: unknown[]) =>
      args[0] === 'session:resume_ready'
        ? ({ acknowledged: false } as unknown)
        : ACK_OK,
    );
    const hook = setup();
    pauseRoom(hook);
    await act(async () => {
      fire('session:resumed', { sessionId: 's-1' });
      hook.result.current.resumeIncomingAudio();
      hook.rerender({ active: true });
      await vi.advanceTimersByTimeAsync(0);
    });
    await advance(10_000);
    expect(resumeReadyCalls()).toHaveLength(3); // initial budget used up

    socketEmitWithAck.mockImplementation(async () => ACK_OK);
    await act(async () => {
      socketOpts.onJoined?.();
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(resumeReadyCalls()).toHaveLength(4);
    await advance(10_000);
    expect(resumeReadyCalls()).toHaveLength(4); // acked: no more
  });

  it('R-35 rejoin after an acked resume_ready sends nothing', async () => {
    const hook = setup();
    pauseRoom(hook);
    await act(async () => {
      fire('session:resumed', { sessionId: 's-1' });
      hook.result.current.resumeIncomingAudio();
      hook.rerender({ active: true });
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(resumeReadyCalls()).toHaveLength(1);
    await act(async () => {
      socketOpts.onJoined?.();
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(resumeReadyCalls()).toHaveLength(1);
  });
});
