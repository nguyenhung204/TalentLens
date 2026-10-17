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
}));
vi.mock('@/components/toast-stack', () => ({ showToast: vi.fn() }));
vi.mock('@/lib/i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }));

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

    act(() => useInterviewSessionStore.getState().setTTSPlaying(true));
    act(() => useInterviewSessionStore.getState().setTTSPlaying(false));

    expect(socketEmit).toHaveBeenCalledWith(
      'tts:playback_finished',
      expect.objectContaining({ sessionId: 's-1', questionId: 'closing-1' }),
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
});
