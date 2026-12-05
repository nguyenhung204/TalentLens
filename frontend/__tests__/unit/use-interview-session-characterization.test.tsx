/**
 * Characterization tests for useInterviewSession's public boundary.
 * They pin the current socket → emit/store behaviour so the hook can be split
 * into sub-hooks without changing what the room observes.
 */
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
import { NO_SPEECH_SILENCE_MS } from '@/lib/interview/timing';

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

function persistSubmission() {
  window.sessionStorage.setItem(
    `interview:answer-submission:${SESSION}`,
    JSON.stringify({
      submissionId: 'sub-1',
      turnId: 'turn-1',
      questionId: 'q-1',
      questionIndex: 1,
      questionText: 'Q',
      answerDurationMs: 1000,
    }),
  );
}

describe('useInterviewSession characterization', () => {
  beforeEach(() => {
    socketHandlers.clear();
    vi.clearAllMocks();
    api.getAnswerSubmissionRecovery.mockImplementation(async () => null);
    api.submitInterviewAnswer.mockImplementation(async () => ({}));
    socketEmitWithAck.mockImplementation(async () => ({ acknowledged: true }));
    useInterviewSessionStore.getState().reset();
    window.sessionStorage.clear();
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  describe('session:question', () => {
    it('stores, persists and acks a new question; re-acks a replay without duplicating', () => {
      renderHook(() => useInterviewSession({ sessionId: SESSION, autoStartMic: true }));
      act(() => fire('session:question', mainQuestion));
      act(() => fire('session:question', mainQuestion));

      const state = useInterviewSessionStore.getState();
      expect(state.questions).toHaveLength(1);
      expect(state.currentQuestion?.questionId).toBe('q-1');
      expect(emitted('session:question_ack')).toEqual([
        ['session:question_ack', { turnId: 'turn-1' }],
        ['session:question_ack', { turnId: 'turn-1' }],
      ]);
      expect(tts.stopPlayback).toHaveBeenCalledTimes(1);
      expect(tts.resumePlayback).toHaveBeenCalledTimes(1);
    });

    it('restores a persisted question after a same-tab reload', () => {
      renderHook(() => useInterviewSession({ sessionId: SESSION, autoStartMic: true }));
      act(() => fire('session:question', mainQuestion));
      useInterviewSessionStore.getState().reset();

      renderHook(() => useInterviewSession({ sessionId: SESSION, autoStartMic: true }));
      expect(useInterviewSessionStore.getState().currentQuestion?.turnId).toBe('turn-1');
    });

    it('treats a closing question as the concluding handshake', () => {
      renderHook(() => useInterviewSession({ sessionId: SESSION, autoStartMic: true }));
      act(() =>
        fire('session:question', {
          questionId: 'closing-1',
          turnId: 'turn-c',
          questionText: 'Goodbye',
          topic: 'closing',
        }),
      );
      expect(useInterviewSessionStore.getState().isConcluding).toBe(true);
      expect(recorder.stopRecording).toHaveBeenCalled();
      expect(tts.resumePlayback).toHaveBeenCalled();
    });

    it('suspends playback for a question that arrives while proctor-paused', () => {
      const { result } = renderHook(() => useInterviewSession({ sessionId: SESSION, autoStartMic: true }));
      act(() => result.current.pauseIncomingAudio());
      tts.resumePlayback.mockClear();
      act(() => fire('session:question', mainQuestion));
      expect(tts.suspendPlayback).toHaveBeenCalledTimes(2);
      expect(tts.resumePlayback).not.toHaveBeenCalled();
    });
  });

  describe('transcripts', () => {
    it('writes a current-turn partial to the store and ignores stale turns', () => {
      renderHook(() => useInterviewSession({ sessionId: SESSION, autoStartMic: true }));
      act(() => fire('session:question', mainQuestion));

      act(() => fire('transcript:partial', { turnId: 'turn-old', text: 'stale words here' }));
      expect(useInterviewSessionStore.getState().partialTranscript).toBe('');

      act(() => fire('transcript:partial', { turnId: 'turn-1', text: 'hello there' }));
      expect(useInterviewSessionStore.getState().partialTranscript).toBe('hello there');

      act(() => fire('transcript:partial', { text: 'missing turn id' }));
      expect(useInterviewSessionStore.getState().partialTranscript).toBe('hello there');
    });

    it('accumulates substantive finals into the draft without auto-posting', () => {
      vi.useFakeTimers();
      renderHook(() => useInterviewSession({ sessionId: SESSION, autoStartMic: true }));
      act(() => fire('session:question', mainQuestion));
      act(() => fire('transcript:final', { turnId: 'turn-1', text: LONG_ANSWER }));
      expect(useInterviewSessionStore.getState().partialTranscript).toBe(LONG_ANSWER);

      act(() => vi.advanceTimersByTime(10_000));
      expect(api.submitInterviewAnswer).not.toHaveBeenCalled();
      expect(emitted('session:no_answer')).toHaveLength(0);
    });

    it('emits session:no_answer after the no-speech window', () => {
      vi.useFakeTimers();
      renderHook(() => useInterviewSession({ sessionId: SESSION, autoStartMic: true }));
      act(() => fire('session:question', mainQuestion));
      act(() => vi.advanceTimersByTime(NO_SPEECH_SILENCE_MS + 10));
      expect(emitted('session:no_answer')).toEqual([
        [
          'session:no_answer',
          { questionId: 'q-1', turnId: 'turn-1', questionIndex: 1 },
        ],
      ]);
      expect(useInterviewSessionStore.getState().isProcessing).toBe(true);
    });

    it('stops listening timers on stream:status checking_microphone', () => {
      vi.useFakeTimers();
      renderHook(() => useInterviewSession({ sessionId: SESSION, autoStartMic: true }));
      act(() => fire('session:question', mainQuestion));
      act(() => fire('stream:status', { status: 'checking_microphone' }));
      act(() => vi.advanceTimersByTime(NO_SPEECH_SILENCE_MS + 10));
      expect(emitted('session:no_answer')).toHaveLength(0);
    });
  });

  describe('answer submission', () => {
    it('submitCurrentAnswer posts the draft and enters processing', async () => {
      const { result } = renderHook(() => useInterviewSession({ sessionId: SESSION, autoStartMic: true }));
      act(() => fire('session:question', mainQuestion));
      act(() => fire('transcript:partial', { turnId: 'turn-1', text: LONG_ANSWER }));

      vi.useFakeTimers();
      let outcome = '';
      await act(async () => {
        const pending = result.current.submitCurrentAnswer();
        await vi.advanceTimersByTimeAsync(3_100);
        outcome = await pending;
      });
      expect(outcome).toBe('submitted');
      expect(api.submitInterviewAnswer).toHaveBeenCalledWith(
        expect.objectContaining({
          sessionId: SESSION,
          questionId: 'q-1',
          turnId: 'turn-1',
          answerText: LONG_ANSWER,
        }),
      );
      expect(useInterviewSessionStore.getState().isProcessing).toBe(true);
    });

    it('submitCurrentAnswer refuses while proctor-paused or with a short draft', async () => {
      const { result } = renderHook(() => useInterviewSession({ sessionId: SESSION, autoStartMic: true }));
      act(() => fire('session:question', mainQuestion));
      // Nothing was said: Finish answers with a visible "nothing heard", never a silent no-op.
      await expect(result.current.submitCurrentAnswer()).resolves.toBe('empty');
      expect(useInterviewSessionStore.getState().finishNotice).toBe('nothing_heard');

      act(() => fire('transcript:partial', { turnId: 'turn-1', text: LONG_ANSWER }));
      act(() => result.current.pauseIncomingAudio());
      await expect(result.current.submitCurrentAnswer()).resolves.toBe('unavailable');
      expect(api.submitInterviewAnswer).not.toHaveBeenCalled();
    });

    it('turn_processed failed for the active submission unlocks processing', async () => {
      const { result } = renderHook(() => useInterviewSession({ sessionId: SESSION, autoStartMic: true }));
      act(() => fire('session:question', mainQuestion));
      act(() => fire('transcript:partial', { turnId: 'turn-1', text: LONG_ANSWER }));
      vi.useFakeTimers();
      await act(async () => {
        const pending = result.current.submitCurrentAnswer();
        await vi.advanceTimersByTimeAsync(3_100);
        await pending;
      });
      const submissionId = (
        api.submitInterviewAnswer.mock.calls[0][0] as { submissionId: string }
      ).submissionId;

      act(() => fire('session:turn_processed', { submissionId: 'other', status: 'failed' }));
      expect(useInterviewSessionStore.getState().isProcessing).toBe(true);

      act(() => fire('session:turn_processed', { submissionId, status: 'failed' }));
      expect(useInterviewSessionStore.getState().isProcessing).toBe(false);
      expect(
        window.sessionStorage.getItem(`interview:answer-submission:${SESSION}`),
      ).toBeNull();
    });

    it('recovers a pending persisted submission into processing on mount and reconnect', async () => {
      persistSubmission();
      api.getAnswerSubmissionRecovery.mockImplementation(async () => ({
        submission_id: 'sub-1',
        status: 'pending',
      }));
      renderHook(() => useInterviewSession({ sessionId: SESSION, autoStartMic: true }));
      await act(async () => undefined);
      expect(api.getAnswerSubmissionRecovery).toHaveBeenCalledWith(SESSION, 'sub-1');
      expect(useInterviewSessionStore.getState().isProcessing).toBe(true);

      await act(async () => fire('connect'));
      expect(api.getAnswerSubmissionRecovery).toHaveBeenCalledTimes(2);
    });

    it('a rejected recovered submission clears storage and stays unlocked', async () => {
      persistSubmission();
      api.getAnswerSubmissionRecovery.mockImplementation(async () => ({
        submission_id: 'sub-1',
        status: 'rejected',
      }));
      renderHook(() => useInterviewSession({ sessionId: SESSION, autoStartMic: true }));
      await act(async () => undefined);
      expect(useInterviewSessionStore.getState().isProcessing).toBe(false);
      expect(
        window.sessionStorage.getItem(`interview:answer-submission:${SESSION}`),
      ).toBeNull();
    });

    it('a network failure during recovery keeps processing', async () => {
      persistSubmission();
      api.getAnswerSubmissionRecovery.mockImplementation(async () => {
        throw new Error('offline');
      });
      renderHook(() => useInterviewSession({ sessionId: SESSION, autoStartMic: true }));
      await act(async () => undefined);
      expect(useInterviewSessionStore.getState().isProcessing).toBe(true);
    });
  });

  describe('tts', () => {
    it('emits playback_finished with the main question id after a soft turn', () => {
      renderHook(() => useInterviewSession({ sessionId: SESSION, autoStartMic: true }));
      act(() => fire('session:question', mainQuestion));
      act(() =>
        fire('session:question', {
          questionId: 'enc-1',
          turnId: 'turn-2',
          questionText: 'Take your time',
          topic: 'encourage',
        }),
      );
      act(() => useInterviewSessionStore.getState().setTTSPlaying(true));
      act(() => useInterviewSessionStore.getState().setTTSPlaying(false));
      expect(emitted('tts:playback_finished')).toEqual([
        [
          'tts:playback_finished',
          { sessionId: SESSION, questionId: 'q-1', turnId: 'turn-2' },
        ],
      ]);
    });

    it('routes tts:stream started/ended by stream id and enqueues audio chunks', () => {
      renderHook(() => useInterviewSession({ sessionId: SESSION, autoStartMic: true }));
      act(() => fire('tts:stream', { sessionId: 'other', streamId: 1, status: 'started' }));
      expect(tts.beginStream).not.toHaveBeenCalled();
      act(() => fire('tts:stream', { sessionId: SESSION, streamId: 7, status: 'started' }));
      act(() => fire('tts:stream', { sessionId: SESSION, streamId: 6, status: 'ended' }));
      expect(tts.markStreamEnded).not.toHaveBeenCalled();
      act(() => fire('tts:stream', { sessionId: SESSION, streamId: 7, status: 'ended' }));
      expect(tts.beginStream).toHaveBeenCalledTimes(1);
      expect(tts.markStreamEnded).toHaveBeenCalledTimes(1);

      const chunk = new ArrayBuffer(4);
      act(() => fire('audio:response', chunk));
      expect(tts.enqueueChunk).toHaveBeenCalledWith(chunk);
    });

    it('drops audio while paused and plays it again after resume', () => {
      const { result, rerender } = renderHook(
        ({ active }: { active: boolean }) =>
          useInterviewSession({ sessionId: SESSION, autoStartMic: active }),
        { initialProps: { active: true } },
      );
      act(() => {
        result.current.pauseIncomingAudio();
        rerender({ active: false });
      });
      act(() => fire('audio:response', new ArrayBuffer(2)));
      expect(tts.enqueueChunk).not.toHaveBeenCalled();
      // Resume is the room becoming active again (the only thing that un-pauses).
      act(() => {
        result.current.resumeIncomingAudio();
        rerender({ active: true });
      });
      act(() => fire('audio:response', new ArrayBuffer(2)));
      expect(tts.enqueueChunk).toHaveBeenCalledTimes(1);
    });

    it('session:interrupted suppresses audio until session:resumed', () => {
      const { rerender } = renderHook(
        ({ active }: { active: boolean }) =>
          useInterviewSession({ sessionId: SESSION, autoStartMic: active }),
        { initialProps: { active: true } },
      );
      act(() => {
        fire('session:interrupted');
        rerender({ active: false });
      });
      expect(tts.suspendPlayback).toHaveBeenCalled();
      act(() => fire('audio:response', new ArrayBuffer(2)));
      expect(tts.enqueueChunk).not.toHaveBeenCalled();
      // session:resumed alone (gate still closed) must NOT reopen audio.
      act(() => fire('session:resumed'));
      act(() => fire('audio:response', new ArrayBuffer(2)));
      expect(tts.enqueueChunk).not.toHaveBeenCalled();
      act(() => rerender({ active: true }));
      expect(tts.resumePlayback).toHaveBeenCalled();
      act(() => fire('audio:response', new ArrayBuffer(2)));
      expect(tts.enqueueChunk).toHaveBeenCalledTimes(1);
    });
  });

  describe('concluding / terminated lifecycle', () => {
    it('concluding stops the mic and sets the concluding flag', () => {
      renderHook(() => useInterviewSession({ sessionId: SESSION, autoStartMic: true }));
      act(() => fire('session:concluding', { questionId: 'closing-1' }));
      expect(useInterviewSessionStore.getState().isConcluding).toBe(true);
      expect(recorder.stopRecording).toHaveBeenCalled();
    });

    it.each([
      ['handshake', 'completed'],
      ['timeout', 'completed'],
      ['ai_down', 'failed'],
    ])('terminated with reason %s → phase %s', (reason, phase) => {
      renderHook(() => useInterviewSession({ sessionId: SESSION, autoStartMic: true }));
      act(() => fire('session:concluding', { questionId: 'closing-1' }));
      act(() => fire('session:terminated', { reason }));
      const state = useInterviewSessionStore.getState();
      expect(state.isConcluding).toBe(false);
      expect(state.phase).toBe(phase);
    });

    it('terminated without a reason is a system failure', () => {
      renderHook(() => useInterviewSession({ sessionId: SESSION, autoStartMic: true }));
      act(() => fire('session:terminated', null));
      expect(useInterviewSessionStore.getState().phase).toBe('failed');
      expect(useInterviewSessionStore.getState().failureReason).toBe('system');
    });

    it('session:complete completes the session', () => {
      renderHook(() => useInterviewSession({ sessionId: SESSION, autoStartMic: true }));
      act(() => fire('session:complete'));
      expect(useInterviewSessionStore.getState().phase).toBe('completed');
    });
  });

  describe('signals and room wiring', () => {
    it('sendReady / sendJoined emit with ack and throw on a negative ack', async () => {
      const { result } = renderHook(() => useInterviewSession({ sessionId: SESSION, autoStartMic: true }));
      await result.current.sendReady();
      await result.current.sendJoined();
      expect(socketEmitWithAck).toHaveBeenCalledWith('session:ready', { sessionId: SESSION });
      expect(socketEmitWithAck).toHaveBeenCalledWith('session:joined', { sessionId: SESSION });

      socketEmitWithAck.mockImplementation(async () => ({ acknowledged: false, error: 'x' }));
      await expect(result.current.sendReady()).rejects.toThrow();
    });

    it('re-sends joined on stream:status connected only for an active room', async () => {
      const inactive = renderHook(() => useInterviewSession({ sessionId: SESSION }));
      await act(async () => fire('stream:status', { status: 'connected' }));
      expect(socketEmitWithAck).not.toHaveBeenCalled();
      inactive.unmount();

      renderHook(() => useInterviewSession({ sessionId: SESSION, autoStartMic: true }));
      await act(async () => fire('stream:status', { status: 'connected' }));
      expect(socketEmitWithAck).toHaveBeenCalledWith('session:joined', { sessionId: SESSION });
    });

    it('autoStartMic resumes sending after the post-TTS echo guard', () => {
      vi.useFakeTimers();
      renderHook(() => useInterviewSession({ sessionId: SESSION, autoStartMic: true }));
      expect(recorder.startRecording).toHaveBeenCalledTimes(1);
      expect(recorder.resumeSending).not.toHaveBeenCalled();
      act(() => vi.advanceTimersByTime(1000));
      expect(recorder.resumeSending).toHaveBeenCalledTimes(1);

      act(() => useInterviewSessionStore.getState().setTTSPlaying(true));
      expect(recorder.pauseSending).toHaveBeenCalled();
    });

    it('syncRecordingClock floors and clamps the elapsed time', () => {
      const { result } = renderHook(() => useInterviewSession({ sessionId: SESSION, autoStartMic: true }));
      act(() => result.current.syncRecordingClock(1234.9));
      act(() => result.current.syncRecordingClock(-5));
      expect(emitted('media:recording_clock')).toEqual([
        ['media:recording_clock', { sessionId: SESSION, elapsedMs: 1234 }],
        ['media:recording_clock', { sessionId: SESSION, elapsedMs: 0 }],
      ]);
    });
  });
});
