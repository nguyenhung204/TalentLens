import { StrictMode } from 'react';
import { act, render, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Handler = (...args: unknown[]) => void;

const socketHandlers = new Map<string, Handler[]>();
const socketEmit = vi.fn();
const fakeSocket = {
  emit: socketEmit,
  emitAudio: vi.fn(() => true),
  emitWithAck: vi.fn(async () => ({ acknowledged: true })),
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

const startRecording = vi.fn(async () => undefined);
const stopRecording = vi.fn();
const recorder = {
  startRecording,
  stopRecording,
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
vi.mock('@/features/interviews/api', () => ({
  getAnswerSubmissionRecovery: vi.fn(async () => null),
  submitInterviewAnswer: vi.fn(async () => ({})),
}));
vi.mock('@/components/toast-stack', () => ({ showToast: vi.fn() }));
vi.mock('@/lib/i18n', () => ({
  useI18n: () => ({ t: (key: string) => key }),
  translate: (_locale: string, key: string) => key,
}));

import * as interviewApi from '@/features/interviews/api';
import { useInterviewSession } from '@/hooks/use-interview-session';
import { useInterviewSessionStore } from '@/stores/interview-session-store';

function fire(event: string, payload: unknown) {
  (socketHandlers.get(event) ?? []).forEach((handler) => handler(payload));
}

const questionPayload = {
  questionId: 'q-1',
  turnId: 'turn-1',
  questionText: 'Tell me about a project you led.',
  topic: 'technical',
};

describe('useInterviewSession lifecycle', () => {
  beforeEach(() => {
    socketHandlers.clear();
    vi.clearAllMocks();
    useInterviewSessionStore.getState().reset();
    window.sessionStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('acknowledges a question even when sessionStorage rejects the write', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('quota', 'QuotaExceededError');
    });
    renderHook(() => useInterviewSession({ sessionId: 's-1' }));

    act(() => fire('session:question', questionPayload));

    expect(useInterviewSessionStore.getState().currentQuestion?.turnId).toBe('turn-1');
    expect(socketEmit).toHaveBeenCalledWith('session:question_ack', {
      turnId: 'turn-1',
    });
  });

  // R-51 concluding/closing: playback_finished carries the closing id
  it('echoes the closing turn id when the goodbye TTS finishes', () => {
    renderHook(() => useInterviewSession({ sessionId: 's-1' }));
    act(() => fire('session:question', questionPayload));
    act(() =>
      fire('session:concluding', {
        sessionId: 's-1',
        message: 'Thank you',
        fallbackTtlMs: 5000,
        questionId: 'closing-1',
      }),
    );

    act(() =>
      fire('tts:stream', { sessionId: 's-1', streamId: 9, status: 'started' }),
    );
    act(() => useInterviewSessionStore.getState().setTTSPlaying(true));
    act(() => useInterviewSessionStore.getState().setTTSPlaying(false));

    expect(socketEmit).toHaveBeenCalledWith(
      'tts:playback_finished',
      expect.objectContaining({ sessionId: 's-1', questionId: 'closing-1' }),
    );
  });

  it('reports the old question id when its audio ends after concluding but before the goodbye stream', () => {
    renderHook(() => useInterviewSession({ sessionId: 's-1' }));
    act(() => fire('session:question', questionPayload));
    act(() =>
      fire('tts:stream', { sessionId: 's-1', streamId: 1, status: 'started' }),
    );
    act(() => useInterviewSessionStore.getState().setTTSPlaying(true));
    act(() =>
      fire('session:concluding', {
        sessionId: 's-1',
        message: 'Thank you',
        fallbackTtlMs: 5000,
        questionId: 'closing-1',
      }),
    );
    // Residual audio of q-1 stops before the goodbye stream has started.
    act(() => useInterviewSessionStore.getState().setTTSPlaying(false));

    const finished = socketEmit.mock.calls.filter(
      ([event]) => event === 'tts:playback_finished',
    );
    expect(finished).toHaveLength(1);
    expect(finished[0][1]).toMatchObject({ questionId: 'q-1' });

    act(() =>
      fire('tts:stream', { sessionId: 's-1', streamId: 2, status: 'started' }),
    );
    act(() => useInterviewSessionStore.getState().setTTSPlaying(true));
    act(() => useInterviewSessionStore.getState().setTTSPlaying(false));
    expect(socketEmit).toHaveBeenLastCalledWith(
      'tts:playback_finished',
      expect.objectContaining({ questionId: 'closing-1' }),
    );
  });

  it('echoes the closing session:question id without a concluding event', () => {
    renderHook(() => useInterviewSession({ sessionId: 's-1' }));
    act(() => fire('session:question', questionPayload));
    act(() =>
      fire('session:question', {
        questionId: 'closing-q',
        turnId: 'turn-closing',
        questionText: 'Goodbye',
        topic: 'closing',
      }),
    );
    act(() =>
      fire('tts:stream', { sessionId: 's-1', streamId: 3, status: 'started' }),
    );
    act(() => useInterviewSessionStore.getState().setTTSPlaying(true));
    act(() => useInterviewSessionStore.getState().setTTSPlaying(false));

    expect(socketEmit).toHaveBeenLastCalledWith(
      'tts:playback_finished',
      expect.objectContaining({ questionId: 'closing-q' }),
    );
  });

  it('forgets the closing id once the session resumes', () => {
    renderHook(() => useInterviewSession({ sessionId: 's-1' }));
    act(() => fire('session:question', questionPayload));
    act(() =>
      fire('session:question', {
        questionId: 'closing-q',
        turnId: 'turn-closing',
        questionText: 'Goodbye',
        topic: 'closing',
      }),
    );
    act(() =>
      fire('tts:stream', { sessionId: 's-1', streamId: 4, status: 'started' }),
    );
    act(() => fire('session:resumed', { sessionId: 's-1' }));
    // A later concluding without an id must not reuse the stale closing id.
    act(() =>
      fire('session:concluding', {
        sessionId: 's-1',
        message: 'Bye',
        fallbackTtlMs: 5000,
      }),
    );
    act(() =>
      fire('tts:stream', { sessionId: 's-1', streamId: 5, status: 'started' }),
    );
    act(() => useInterviewSessionStore.getState().setTTSPlaying(true));
    act(() => useInterviewSessionStore.getState().setTTSPlaying(false));

    expect(socketEmit).toHaveBeenLastCalledWith(
      'tts:playback_finished',
      expect.objectContaining({ questionId: 'q-1' }),
    );
  });

  it('restarts the mic after a StrictMode simulated remount', () => {
    function ActiveRoomProbe() {
      useInterviewSession({ sessionId: 's-1', autoStartMic: true });
      return null;
    }
    render(
      <StrictMode>
        <ActiveRoomProbe />
      </StrictMode>,
    );
    // StrictMode: effect → cleanup → effect. The second run must start the mic
    // again (the recorder's own cleanup stopped it); startRecording is
    // idempotent, so this never opens a second capture.
    expect(startRecording).toHaveBeenCalledTimes(2);
  });

  it('does not start the mic while the room is not active', () => {
    renderHook(() => useInterviewSession({ sessionId: 's-1', autoStartMic: false }));
    expect(startRecording).not.toHaveBeenCalled();
  });

  it('R-30 a failed receipt reopens the turn, then a system termination fails the session', async () => {
    vi.useFakeTimers();
    try {
      const { result } = renderHook(() =>
        useInterviewSession({ sessionId: 's-1', autoStartMic: true }),
      );
      act(() => fire('session:question', questionPayload));
      act(() =>
        fire('transcript:final', {
          turnId: 'turn-1',
          text: 'Tôi đã dùng React trong ba năm qua',
        }),
      );
      await act(async () => {
        void result.current.submitCurrentAnswer();
        await vi.advanceTimersByTimeAsync(500);
      });
      const submit = vi.mocked(interviewApi.submitInterviewAnswer);
      expect(submit).toHaveBeenCalledTimes(1);
      const { submissionId } = submit.mock.calls[0][0] as unknown as { submissionId: string };

      act(() => fire('session:turn_processed', { submissionId, status: 'failed' }));
      expect(useInterviewSessionStore.getState().isProcessing).toBe(false);

      // The turn is open again: Finish posts a second time.
      act(() =>
        fire('transcript:final', {
          turnId: 'turn-1',
          text: 'Tôi đã dùng React trong ba năm qua thật sự',
        }),
      );
      await act(async () => {
        void result.current.submitCurrentAnswer();
        await vi.advanceTimersByTimeAsync(500);
      });
      expect(submit).toHaveBeenCalledTimes(2);

      act(() => fire('session:terminated', { sessionId: 's-1', reason: 'system' }));
      expect(useInterviewSessionStore.getState().phase).toBe('failed');
      expect(useInterviewSessionStore.getState().failureReason).toBe('system');
    } finally {
      vi.useRealTimers();
    }
  });

  it('R-32 session:complete cancels a settling Finish and silences every timer', async () => {
    vi.useFakeTimers();
    try {
      const { result } = renderHook(() =>
        useInterviewSession({ sessionId: 's-1', autoStartMic: true }),
      );
      act(() => fire('session:question', questionPayload));
      act(() => fire('transcript:partial', { turnId: 'turn-1', text: 'Tôi dùng Redis để cache' }));
      await act(async () => {
        void result.current.submitCurrentAnswer();
        await vi.advanceTimersByTimeAsync(500);
      });

      act(() => fire('session:complete', { sessionId: 's-1' }));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(30_000);
      });

      expect(vi.mocked(interviewApi.submitInterviewAnswer)).not.toHaveBeenCalled();
      expect(socketEmit).not.toHaveBeenCalledWith('session:no_answer', expect.anything());
      expect(useInterviewSessionStore.getState().phase).toBe('completed');
    } finally {
      vi.useRealTimers();
    }
  });
});
