/**
 * Job 007 (tester, round 1) — cases outside the spec map, driven through the
 * real useInterviewSession hook. Only the browser boundary is faked.
 * All timeouts are hard numbers on purpose (never the code's constants).
 *
 * E-1  Finish twice in a row (no await between the calls)
 * E-2  a final lands right at / right after the settle deadline
 * E-3  the room is deactivated (pause without a server event) while settling
 * E-4  resume while the socket is down: resume_ready is re-sent on rejoin
 * E-5  session:resumed arrives AFTER the room is already active again
 * E-6  Finish is refused while TTS plays / concluding (no POST, no timers lost)
 * E-9  a real socket drop + rejoin mid-turn (R-48): Finish and the silence clock survive
 * E-10 a long drop, rejoin, same-turn replay from the gateway (R-49): the turn opens after TTS
 * E-11 resumeIncomingAudio() behind a closed gate (share picker) must not un-pause audio
 * E-8  Finish asks the gateway to release a held-back final (answer:finalize) and uses it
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

describe('job 007 edge cases (tester)', () => {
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

  it('E-1 Finish called twice back to back posts exactly once', async () => {
    const hook = setup();
    act(() => fire('transcript:final', { turnId: TURN, text: FINAL_OK }));
    let outcomes: unknown[] = [];
    await act(async () => {
      const a = hook.result.current.submitCurrentAnswer();
      const b = hook.result.current.submitCurrentAnswer();
      await vi.advanceTimersByTimeAsync(4_000);
      outcomes = [await a, await b];
    });
    expect(submitInterviewAnswer).toHaveBeenCalledTimes(1);
    expect(outcomes).toContain('unavailable');
  });

  it('E-2a a final 10 ms before the settle deadline is the text that is posted, once', async () => {
    const hook = setup();
    act(() => fire('transcript:partial', { turnId: TURN, text: PARTIAL_OK }));
    await act(async () => {
      void hook.result.current.submitCurrentAnswer();
      await vi.advanceTimersByTimeAsync(2_990);
    });
    expect(submitInterviewAnswer).not.toHaveBeenCalled();
    act(() => fire('transcript:final', { turnId: TURN, text: FINAL_OK }));
    await advance(5_000);
    expect(submitInterviewAnswer).toHaveBeenCalledTimes(1);
    expect(submitInterviewAnswer).toHaveBeenCalledWith(
      expect.objectContaining({ answerText: FINAL_OK }),
    );
  });

  it('E-2b a final that lands right after the deadline never causes a second POST', async () => {
    const hook = setup();
    act(() => fire('transcript:partial', { turnId: TURN, text: PARTIAL_OK }));
    await act(async () => {
      void hook.result.current.submitCurrentAnswer();
      await vi.advanceTimersByTimeAsync(3_050);
    });
    expect(submitInterviewAnswer).toHaveBeenCalledTimes(1);
    expect(submitInterviewAnswer).toHaveBeenCalledWith(
      expect.objectContaining({ answerText: PARTIAL_OK }),
    );
    act(() => fire('transcript:final', { turnId: TURN, text: FINAL_OK }));
    await advance(20_000);
    expect(submitInterviewAnswer).toHaveBeenCalledTimes(1);
  });

  it('E-3 deactivating the room (no server event) while settling cancels the click', async () => {
    const hook = setup();
    act(() => fire('transcript:partial', { turnId: TURN, text: PARTIAL_OK }));
    await act(async () => {
      void hook.result.current.submitCurrentAnswer();
      await vi.advanceTimersByTimeAsync(500);
    });
    act(() => {
      hook.result.current.pauseIncomingAudio();
      hook.rerender({ active: false });
    });
    await advance(5_000);
    expect(submitInterviewAnswer).not.toHaveBeenCalled();
    expect(useInterviewSessionStore.getState().isFinishingAnswer).toBe(false);
  });

  it('E-3b pause while the Finish POST is in flight: no duplicate POST after resume', async () => {
    const hook = setup();
    let release: (v: object) => void = () => undefined;
    submitInterviewAnswer.mockImplementationOnce(
      () => new Promise((resolve) => (release = resolve)),
    );
    act(() => fire('transcript:final', { turnId: TURN, text: FINAL_OK }));
    await act(async () => {
      void hook.result.current.submitCurrentAnswer();
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(submitInterviewAnswer).toHaveBeenCalledTimes(1);
    pauseRoom(hook);
    await act(async () => {
      release({});
      await vi.advanceTimersByTimeAsync(0);
    });
    await act(async () => {
      fire('session:resumed', { sessionId: 's-1' });
      hook.result.current.resumeIncomingAudio();
      hook.rerender({ active: true });
      await vi.advanceTimersByTimeAsync(0);
    });
    await advance(20_000);
    expect(submitInterviewAnswer).toHaveBeenCalledTimes(1);
    // The sent answer is still being processed, so the gateway must be told not to re-ask.
    expect(resumeReadyCalls()[0]?.[1]).toMatchObject({ awaitingResponse: true });
  });

  it('E-4 resume_ready that cannot reach the gateway is re-sent when the socket rejoins', async () => {
    socketEmitWithAck.mockImplementation(async (...args: unknown[]) => {
      if (args[0] === 'session:resume_ready') throw new Error('socket down');
      return ACK_OK;
    });
    const hook = setup();
    pauseRoom(hook);
    await act(async () => {
      fire('session:resumed', { sessionId: 's-1' });
      hook.result.current.resumeIncomingAudio();
      hook.rerender({ active: true });
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(resumeReadyCalls()).toHaveLength(1);

    // Transport comes back and re-joins; the gateway now answers.
    socketEmitWithAck.mockImplementation(async () => ACK_OK);
    await act(async () => {
      socketOpts.onJoined?.();
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(resumeReadyCalls()).toHaveLength(2);
    await advance(10_000);
    expect(resumeReadyCalls()).toHaveLength(2);
  });

  it('E-5 session:resumed arriving after the room is active does not break the turn', async () => {
    const hook = setup();
    pauseRoom(hook);
    await act(async () => {
      hook.result.current.resumeIncomingAudio();
      hook.rerender({ active: true });
      await vi.advanceTimersByTimeAsync(0);
    });
    await act(async () => {
      fire('session:resumed', { sessionId: 's-1' });
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(resumeReadyCalls()).toHaveLength(1);
    act(() => fire('transcript:final', { turnId: TURN, text: FINAL_OK }));
    await act(async () => {
      void hook.result.current.submitCurrentAnswer();
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(submitInterviewAnswer).toHaveBeenCalledTimes(1);
  });

  it('E-5b the silence clock still runs when session:resumed lands after activation', async () => {
    const hook = setup();
    pauseRoom(hook);
    await act(async () => {
      hook.result.current.resumeIncomingAudio();
      hook.rerender({ active: true });
      await vi.advanceTimersByTimeAsync(0);
    });
    await act(async () => {
      fire('session:resumed', { sessionId: 's-1' });
      await vi.advanceTimersByTimeAsync(0);
    });
    await advance(16_000);
    expect(noAnswerEmits()).toHaveLength(1);
  });

  it('E-6 Finish while TTS is playing does nothing and keeps the room usable', async () => {
    const hook = setup();
    act(() => useInterviewSessionStore.getState().setTTSPlaying(true));
    act(() => fire('transcript:final', { turnId: TURN, text: FINAL_OK }));
    let outcome: unknown;
    await act(async () => {
      outcome = await hook.result.current.submitCurrentAnswer();
    });
    expect(outcome).toBe('unavailable');
    expect(submitInterviewAnswer).not.toHaveBeenCalled();
    expect(useInterviewSessionStore.getState().isFinishingAnswer).toBe(false);
  });

  it('E-8 Finish emits answer:finalize and posts the flushed final without waiting for the deadline', async () => {
    const hook = setup();
    act(() => fire('transcript:partial', { turnId: TURN, text: PARTIAL_OK }));
    socketEmitWithAck.mockImplementation(async (...args: unknown[]) => {
      if (args[0] === 'answer:finalize') {
        // The gateway emits transcript:final before it acks.
        fire('transcript:final', { turnId: TURN, text: FINAL_OK });
        return { flushed: true };
      }
      return ACK_OK;
    });
    await act(async () => {
      void hook.result.current.submitCurrentAnswer();
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(socketEmitWithAck).toHaveBeenCalledWith('answer:finalize', {
      sessionId: 's-1',
      turnId: TURN,
    });
    expect(submitInterviewAnswer).toHaveBeenCalledTimes(1);
    expect(submitInterviewAnswer).toHaveBeenCalledWith(
      expect.objectContaining({ answerText: FINAL_OK }),
    );
  });

  it('E-9 (R-48) a socket drop and rejoin mid-turn keeps the turn: Finish posts and the clock runs', async () => {
    const hook = setup();
    act(() => fire('transcript:partial', { turnId: TURN, text: PARTIAL_OK }));
    act(() => socketOpts.onDisconnected?.());
    await advance(5_000);
    await act(async () => {
      socketOpts.onJoined?.();
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(useInterviewSessionStore.getState().currentQuestion?.turnId).toBe(TURN);
    expect(resumeReadyCalls()).toHaveLength(0); // not a pause cycle
    await act(async () => {
      void hook.result.current.submitCurrentAnswer();
      await vi.advanceTimersByTimeAsync(3_100);
    });
    expect(submitInterviewAnswer).toHaveBeenCalledTimes(1);
  });

  it('E-9b (R-48) after a drop and rejoin with no speech the silence clock still ends the turn', async () => {
    setup();
    act(() => socketOpts.onDisconnected?.());
    await act(async () => {
      socketOpts.onJoined?.();
      await vi.advanceTimersByTimeAsync(0);
    });
    await advance(16_000);
    expect(noAnswerEmits()).toHaveLength(1);
  });

  it('E-10 (R-49) a drop, rejoin and same-turn replay opens the turn once its TTS ends', async () => {
    setup();
    act(() => socketOpts.onDisconnected?.());
    await advance(20_000);
    await act(async () => {
      socketOpts.onJoined?.();
      await vi.advanceTimersByTimeAsync(0);
    });
    act(() => fire('session:question', question)); // replayDelivered, same turnId
    act(() => useInterviewSessionStore.getState().setTTSPlaying(true));
    act(() => useInterviewSessionStore.getState().setTTSPlaying(false));
    await advance(16_000);
    expect(noAnswerEmits().length).toBeGreaterThanOrEqual(1);
    expect(noAnswerEmits().at(-1)?.[1]).toMatchObject({ turnId: TURN });
  });

  it('E-11 audio stays paused after the server accepts the resume until the room is active', async () => {
    const hook = setup();
    pauseRoom(hook);
    // The room shell calls resumeIncomingAudio as soon as the server accepts the
    // resume, i.e. while the candidate is still in the share picker / fullscreen gate.
    act(() => {
      fire('session:resumed', { sessionId: 's-1' });
      hook.result.current.resumeIncomingAudio();
    });
    act(() => fire('audio:response', new ArrayBuffer(2)));
    expect(tts.enqueueChunk).not.toHaveBeenCalled();
    await advance(20_000);
    expect(noAnswerEmits()).toHaveLength(0);
    expect(resumeReadyCalls()).toHaveLength(0);

    await act(async () => {
      hook.rerender({ active: true });
      await vi.advanceTimersByTimeAsync(0);
    });
    act(() => fire('audio:response', new ArrayBuffer(2)));
    expect(tts.enqueueChunk).toHaveBeenCalledTimes(1);
    expect(resumeReadyCalls()).toHaveLength(1);
  });
});
