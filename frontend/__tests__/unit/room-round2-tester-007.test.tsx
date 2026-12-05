/**
 * Job 007 (tester, review round 2) - adversarial cases on the round 2 delta:
 *  E-12 Finish works again after a socket drop gave the click back
 *  E-13 the first abort cause wins (pause, then a drop, is not "recoverable")
 *  E-14 the silence clock handed back after a drop ends the turn with no speech
 *  E-15 repeated rejoins with a never-acked resume_ready stay bounded
 *  E-16 a drop while the session concludes leaves no Finish chrome and no clock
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


const FINAL_TEXT = 'Tôi dùng Redis để cache dữ liệu phiên làm việc và đặt thời gian hết hạn.';

async function startSettlingFinish(hook: Hook) {
  act(() => fire('transcript:partial', { turnId: TURN, text: PARTIAL_OK }));
  await act(async () => {
    void hook.result.current.submitCurrentAnswer();
    await vi.advanceTimersByTimeAsync(500);
  });
}

describe('job 007 round 2 - tester adversarial', () => {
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

  it('E-12 after a drop gave the Finish click back, the candidate can press Finish again and it posts once', async () => {
    const hook = setup();
    await startSettlingFinish(hook);
    act(() => socketOpts.onDisconnected?.());
    await act(async () => {
      socketOpts.onJoined?.();
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(useInterviewSessionStore.getState().isFinishingAnswer).toBe(false);
    expect(submitInterviewAnswer).not.toHaveBeenCalled();

    act(() => fire('transcript:final', { turnId: TURN, text: FINAL_TEXT }));
    let outcome: unknown;
    await act(async () => {
      outcome = await hook.result.current.submitCurrentAnswer();
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(outcome).not.toBe('unavailable');
    expect(submitInterviewAnswer).toHaveBeenCalledTimes(1);
    expect(submitInterviewAnswer.mock.calls[0][0]).toMatchObject({ answerText: FINAL_TEXT });
    await advance(30_000);
    expect(submitInterviewAnswer).toHaveBeenCalledTimes(1);
  });

  it('E-13 the first abort cause wins: a pause followed by a drop never reports "send failed"', async () => {
    const hook = setup();
    await startSettlingFinish(hook);
    // Two separate sync act() calls: no microtask runs between them, so the
    // settling click sees the pause first and the drop second.
    pauseRoom(hook);
    act(() => socketOpts.onDisconnected?.());
    await advance(100); // the notice would show now (it self-clears after a few seconds)
    expect(useInterviewSessionStore.getState().finishNotice).toBeNull();
    expect(useInterviewSessionStore.getState().isFinishingAnswer).toBe(false);
    await advance(30_000);
    expect(submitInterviewAnswer).not.toHaveBeenCalled();
    expect(noAnswerEmits()).toHaveLength(0); // paused room: no clock
  });

  it('E-14 a drop while Finish settles on turn A does not touch turn B that arrived meanwhile', async () => {
    const hook = setup();
    await startSettlingFinish(hook);
    act(() => {
      socketOpts.onDisconnected?.();
      fire('session:question', { ...question, questionId: 'q-2', turnId: 's-1:T2' });
    });
    await advance(100);
    expect(useInterviewSessionStore.getState().finishNotice).toBeNull();
    expect(submitInterviewAnswer).not.toHaveBeenCalled();
  });

  it('E-15 never-acked resume_ready with repeated rejoins stays bounded (3 attempts per rejoin)', async () => {
    socketEmitWithAck.mockImplementation(async (...args: unknown[]) =>
      args[0] === 'session:resume_ready' ? ({ acknowledged: false } as unknown) : ACK_OK,
    );
    const hook = setup();
    pauseRoom(hook);
    await act(async () => {
      fire('session:resumed', { sessionId: 's-1' });
      hook.result.current.resumeIncomingAudio();
      hook.rerender({ active: true });
      await vi.advanceTimersByTimeAsync(0);
    });
    await advance(20_000);
    expect(resumeReadyCalls()).toHaveLength(3);
    for (let rejoin = 1; rejoin <= 4; rejoin++) {
      await act(async () => {
        socketOpts.onJoined?.();
        await vi.advanceTimersByTimeAsync(20_000);
      });
      expect(resumeReadyCalls()).toHaveLength(3 + 3 * rejoin);
    }
    await advance(120_000);
    expect(resumeReadyCalls()).toHaveLength(15); // quiet without a rejoin
  });

  it('E-16 a drop and then "concluding" gives no Finish clock, no POST and no no_answer', async () => {
    const hook = setup();
    await startSettlingFinish(hook);
    act(() => {
      socketOpts.onDisconnected?.();
      fire('session:concluding', { sessionId: 's-1' });
    });
    await act(async () => {
      socketOpts.onJoined?.();
      await vi.advanceTimersByTimeAsync(40_000);
    });
    expect(submitInterviewAnswer).not.toHaveBeenCalled();
    expect(noAnswerEmits()).toHaveLength(0);
    expect(useInterviewSessionStore.getState().finishHint).toBeFalsy();
  });

  it('E-18 a drop and an unmount in the same tick leave no silence clock behind', async () => {
    const hook = setup();
    await startSettlingFinish(hook);
    act(() => {
      socketOpts.onDisconnected?.();
      hook.unmount();
    });
    await advance(60_000);
    expect(noAnswerEmits()).toHaveLength(0);
    expect(submitInterviewAnswer).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});
