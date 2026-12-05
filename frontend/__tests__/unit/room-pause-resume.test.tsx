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

  // ---- helpers for the scenario tests below ------------------------------------
  const ACK_OK = { acknowledged: true, flushed: false, replayed: 'none' };
  const resumeReadyCalls = () =>
    socketEmitWithAck.mock.calls.filter(([event]) => event === 'session:resume_ready');

  async function speakAndFinish(hook: Hook, text: string, turnId = 's-1:T1') {
    act(() => fire('transcript:final', { turnId, text }));
    await act(async () => {
      void hook.result.current.submitCurrentAnswer();
      await vi.advanceTimersByTimeAsync(500);
    });
  }

  const NEXT_QUESTION = {
    questionId: 'q-2',
    turnId: 's-1:T2',
    questionText: 'Which database did you choose and why?',
    topic: 'technical',
  };

  afterEach(() => {
    socketEmitWithAck.mockImplementation(async () => ACK_OK);
  });

  it('R-04 first question: mic opens after the echo guard and the silence clock runs', async () => {
    setup();
    expect(recorder.resumeSending).not.toHaveBeenCalled();
    await advance(1_100);
    expect(recorder.resumeSending).toHaveBeenCalled();
    await advance(15_000);
    expect(noAnswerEmits()).toHaveLength(1);
  });

  it('R-11 a POST refused with 400 because of a pause race is silent and Finish works after resume', async () => {
    const toasts: string[] = [];
    const onToast = (e: Event) => toasts.push((e as CustomEvent).detail.message);
    window.addEventListener('interview:toast', onToast);
    const hook = setup();
    submitInterviewAnswer.mockImplementationOnce(async () => {
      // The pause lands while the POST is in flight; the gateway answers 400.
      fire('session:interrupted', { sessionId: 's-1' });
      hook.result.current.pauseIncomingAudio();
      throw Object.assign(new Error('session is paused'), { status: 400 });
    });
    await speakAndFinish(hook, 'Tôi đã dùng React trong ba năm qua');
    expect(submitInterviewAnswer).toHaveBeenCalledTimes(1);
    expect(toasts).not.toContain('toast.answerSendFailed');
    window.removeEventListener('interview:toast', onToast);

    act(() => hook.rerender({ active: false }));
    await resumeRoom(hook);
    await speakAndFinish(hook, 'Tôi đã dùng React trong ba năm qua thật sự');
    expect(submitInterviewAnswer).toHaveBeenCalledTimes(2);
  });

  it('R-13 processing safety retries once with the same submission, then reopens the turn', async () => {
    const hook = setup();
    await speakAndFinish(hook, 'Tôi đã dùng React trong ba năm qua');
    const first = submitInterviewAnswer.mock.calls[0][0] as { submissionId: string };

    await advance(46_000);
    expect(submitInterviewAnswer).toHaveBeenCalledTimes(2);
    expect((submitInterviewAnswer.mock.calls[1][0] as { submissionId: string }).submissionId).toBe(
      first.submissionId,
    );

    await advance(46_000);
    expect(useInterviewSessionStore.getState().isProcessing).toBe(false);
    await speakAndFinish(hook, 'Tôi đã dùng React trong ba năm qua thật sự');
    expect(submitInterviewAnswer).toHaveBeenCalledTimes(3);
  });

  it.each([
    ['R-21 next', 'technical', 's-1:T2'],
    ['R-23 follow_up', 'follow_up', 's-1:T1:fu-1'],
    ['R-24 clarify', 'clarify', 's-1:T1:cl-1'],
    ['R-25 encourage', 'encourage', 's-1:T1:en-1'],
    ['R-26 redirect', 'redirect', 's-1:T1:re-1'],
    ['R-27 confirm', 'confirm', 's-1:T1:co-1'],
    ['R-28 meta', 'meta', 's-1:T1:repeat-1'],
  ])('%s opens a fresh turn the candidate can answer', async (_name, topic, turnId) => {
    const hook = setup();
    await speakAndFinish(hook, 'Tôi đã dùng React trong ba năm qua');
    act(() =>
      fire('session:turn_processed', {
        sessionId: 's-1',
        submissionId: (submitInterviewAnswer.mock.calls[0][0] as { submissionId: string })
          .submissionId,
        status: 'accepted',
      }),
    );
    act(() =>
      fire('session:question', {
        ...NEXT_QUESTION,
        questionId: topic === 'technical' ? 'q-2' : `q-1-${topic}-1`,
        turnId,
        topic,
      }),
    );
    // The interviewer speaks it, then the turn is open.
    act(() => useInterviewSessionStore.getState().setTTSPlaying(true));
    act(() => useInterviewSessionStore.getState().setTTSPlaying(false));
    await advance(1_100);

    await speakAndFinish(hook, 'Câu trả lời mới của tôi cho lượt này', turnId);
    expect(submitInterviewAnswer).toHaveBeenCalledTimes(2);
    expect(submitInterviewAnswer).toHaveBeenLastCalledWith(
      expect.objectContaining({ turnId }),
    );
  });

  it('R-29 a wait receipt reopens the turn at once and Finish works again', async () => {
    const hook = setup();
    await speakAndFinish(hook, 'Tôi đã dùng React trong ba năm qua');
    const first = submitInterviewAnswer.mock.calls[0][0] as { submissionId: string };
    expect(useInterviewSessionStore.getState().isProcessing).toBe(true);

    act(() =>
      fire('session:turn_processed', {
        sessionId: 's-1',
        submissionId: first.submissionId,
        status: 'accepted',
        appliedAction: 'wait',
      }),
    );
    expect(useInterviewSessionStore.getState().isProcessing).toBe(false);

    await speakAndFinish(hook, 'Tôi đã dùng React trong ba năm qua thật sự');
    expect(submitInterviewAnswer).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['R-37 page_hide', 'page_hide'],
    ['R-38 camera_stopped', 'camera_stopped'],
    ['R-38 screen_share_stopped', 'screen_share_stopped'],
    ['R-35 tab_hidden', 'tab_hidden'],
    ['R-36 fullscreen_exit', 'fullscreen_exit'],
  ])('%s: pause then resume reopens the turn and asks the gateway to re-ask', async (_n, reason) => {
    const hook = setup();
    act(() => {
      hook.result.current.pauseIncomingAudio();
      hook.rerender({ active: false });
      fire('session:interrupted', { sessionId: 's-1', reasons: [reason] });
    });
    expect(resumeReadyCalls()).toHaveLength(0);
    await resumeRoom(hook);

    expect(resumeReadyCalls()).toHaveLength(1);
    expect(resumeReadyCalls()[0][1]).toMatchObject({
      sessionId: 's-1',
      turnId: 's-1:T1',
      awaitingResponse: false,
    });
    await speakAndFinish(hook, 'Tôi đã dùng React trong ba năm qua');
    expect(submitInterviewAnswer).toHaveBeenCalledTimes(1);
  });

  it('R-35 a server resume behind a closed gate sends nothing and keeps audio paused', async () => {
    const hook = setup();
    tts.resumePlayback.mockClear();
    pauseRoom(hook);
    act(() => fire('session:resumed', { sessionId: 's-1' }));
    await advance(20_000);
    expect(resumeReadyCalls()).toHaveLength(0);
    expect(noAnswerEmits()).toHaveLength(0);
    expect(tts.resumePlayback).not.toHaveBeenCalled();
  });

  it('R-41 a pause during TTS cancels it; after resume the re-asked question opens the turn', async () => {
    const hook = setup();
    act(() => useInterviewSessionStore.getState().setTTSPlaying(true));
    pauseRoom(hook);
    expect(tts.suspendPlayback).toHaveBeenCalled();
    act(() => useInterviewSessionStore.getState().setTTSPlaying(false));
    await resumeRoom(hook);
    expect(resumeReadyCalls()).toHaveLength(1);

    // The gateway re-asks; the question is spoken again.
    act(() => fire('session:question', question));
    act(() => useInterviewSessionStore.getState().setTTSPlaying(true));
    act(() => useInterviewSessionStore.getState().setTTSPlaying(false));
    await advance(16_000);
    expect(noAnswerEmits()).toHaveLength(1);
  });

  it('R-42 a pause while an answer is processing keeps processing and tells the gateway not to re-ask', async () => {
    const hook = setup();
    await speakAndFinish(hook, 'Tôi đã dùng React trong ba năm qua');
    expect(useInterviewSessionStore.getState().isProcessing).toBe(true);

    pauseRoom(hook);
    expect(useInterviewSessionStore.getState().isProcessing).toBe(true);
    await resumeRoom(hook);

    expect(useInterviewSessionStore.getState().isProcessing).toBe(true);
    expect(resumeReadyCalls()).toHaveLength(1);
    expect(resumeReadyCalls()[0][1]).toMatchObject({ awaitingResponse: true });
    // The next question (the pending one) is accepted after resume.
    act(() => fire('session:question', NEXT_QUESTION));
    expect(useInterviewSessionStore.getState().currentQuestion?.turnId).toBe('s-1:T2');
  });

  it('R-43 a no_answer sent right before a pause is sent again after resume', async () => {
    const hook = setup();
    await advance(16_000);
    expect(noAnswerEmits()).toHaveLength(1);

    pauseRoom(hook);
    await resumeRoom(hook);
    await advance(16_000);
    expect(noAnswerEmits()).toHaveLength(2);
    expect(noAnswerEmits()[1][1]).toMatchObject({ turnId: 's-1:T1' });
  });

  it('R-47 a server-initiated pause is followed and resumes like a proctor pause', async () => {
    const onServerInterrupt = vi.fn();
    const hook = renderHook(
      ({ active }: { active: boolean }) =>
        useInterviewSession({ sessionId: 's-1', autoStartMic: active, onServerInterrupt }),
      { initialProps: { active: true } },
    );
    act(() => fire('session:question', question));
    act(() => {
      fire('session:interrupted', { sessionId: 's-1', reasons: ['idle_timeout'] });
      hook.rerender({ active: false });
    });
    expect(onServerInterrupt).toHaveBeenCalledWith(
      expect.objectContaining({ reasons: ['idle_timeout'] }),
    );
    await act(async () => {
      fire('session:resumed', { sessionId: 's-1' });
      hook.rerender({ active: true });
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(resumeReadyCalls()).toHaveLength(1);
    await advance(16_000);
    expect(noAnswerEmits()).toHaveLength(1);
  });

  it('R-48 a short socket loss keeps the turn and Finish usable', async () => {
    const hook = setup();
    act(() => fire('transcript:partial', { turnId: 's-1:T1', text: SHORT_SPEECH }));
    // Transport reconnects and the room is re-joined.
    await act(async () => {
      fire('stream:status', { status: 'connected' });
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(useInterviewSessionStore.getState().currentQuestion?.turnId).toBe('s-1:T1');
    await act(async () => {
      void hook.result.current.submitCurrentAnswer();
      await vi.advanceTimersByTimeAsync(4_000);
    });
    expect(submitInterviewAnswer).toHaveBeenCalledTimes(1);
  });

  it('R-49 a long socket loss replays the delivered question and the turn opens after TTS', async () => {
    setup();
    // recoverTurnId rejoin -> the gateway replays the same turn.
    act(() => fire('session:question', question));
    act(() => useInterviewSessionStore.getState().setTTSPlaying(true));
    act(() => useInterviewSessionStore.getState().setTTSPlaying(false));
    await advance(16_000);
    expect(noAnswerEmits()).toHaveLength(1);
    expect(noAnswerEmits()[0][1]).toMatchObject({ turnId: 's-1:T1' });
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
