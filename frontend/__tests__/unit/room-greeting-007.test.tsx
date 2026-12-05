/**
 * Job 007 (tester, round 1) — R-03: the greeting has no Finish button and opens
 * no listening clock, before or after its TTS ends. Real InterviewRoomShell +
 * real useInterviewSession; only the browser boundary is faked.
 * All timeouts are hard numbers (never the code's constants).
 */
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Handler = (...args: unknown[]) => void;

const h = vi.hoisted(() => {
  const handlers = new Map<string, Array<(...args: unknown[]) => void>>();
  const socketEmit = vi.fn();
  const socketEmitWithAck = vi.fn(async (..._args: unknown[]) => ({
    acknowledged: true,
    flushed: false,
    replayed: 'none',
  }));
  return {
    handlers,
    socketEmit,
    socketEmitWithAck,
    fs: { on: false },
    push: vi.fn(),
    router: { push: vi.fn() },
    i18n: { t: (key: string) => key, locale: 'en' },
    recorder: {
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
      audioInputs: [] as unknown[],
      selectedDeviceId: null,
    },
    tts: {
      enqueueChunk: vi.fn(),
      beginStream: vi.fn(),
      markStreamEnded: vi.fn(),
      isPlaying: false,
      unlockAudio: vi.fn(),
      stopPlayback: vi.fn(),
      suspendPlayback: vi.fn(),
      resumePlayback: vi.fn(),
    },
    media: {
      cameraStream: null,
      screenStream: null,
      startRecording: vi.fn(async () => undefined),
      stopRecording: vi.fn(async () => undefined),
      finalizeManifest: vi.fn(async () => undefined),
    },
    api: {
      getInterviewSessionCheckpoint: vi.fn<(...a: unknown[]) => Promise<unknown>>(),
      startInterviewSession: vi.fn<(...a: unknown[]) => Promise<unknown>>(),
      resumeInterviewSession: vi.fn<(...a: unknown[]) => Promise<unknown>>(),
      interruptInterview: vi.fn<(...a: unknown[]) => Promise<unknown>>(),
      endInterviewSession: vi.fn<(...a: unknown[]) => Promise<unknown>>(),
      submitInterviewAnswer: vi.fn<(...a: unknown[]) => Promise<unknown>>(),
      getAnswerSubmissionRecovery: vi.fn(async () => null),
    },
    reporter: {
      reporter: null,
      reportCaptureFlag: vi.fn(),
      reportMicSignal: vi.fn(),
    },
  };
});

vi.mock('next/navigation', () => ({ useRouter: () => h.router }));
vi.mock('@/hooks/use-socket', () => ({
  useSocket: () => ({
    emit: h.socketEmit,
    emitAudio: vi.fn(() => true),
    emitWithAck: h.socketEmitWithAck,
    on: (event: string, handler: Handler) => {
      h.handlers.set(event, [...(h.handlers.get(event) ?? []), handler]);
    },
    off: (event: string, handler: Handler) => {
      h.handlers.set(
        event,
        (h.handlers.get(event) ?? []).filter((x) => x !== handler),
      );
    },
  }),
}));
vi.mock('@/hooks/use-audio-recorder', () => ({ useAudioRecorder: () => h.recorder }));
vi.mock('@/hooks/use-tts-player', () => ({ useTTSPlayer: () => h.tts }));
vi.mock('@/hooks/use-flow-control', () => ({ useFlowControl: () => undefined }));
vi.mock('@/hooks/use-interview-media', () => ({ useInterviewMedia: () => h.media }));
vi.mock('@/hooks/use-face-presence', () => ({ useFacePresence: () => undefined }));
vi.mock('@/lib/proctoring/use-proctor-reporter', () => ({
  useProctorReporter: () => h.reporter,
}));
vi.mock('@/features/interviews/api', () => h.api);
vi.mock('@/lib/i18n', () => ({
  useI18n: () => h.i18n,
  translate: (_locale: string, key: string) => key,
}));
vi.mock('@/components/toast-stack', () => ({ showToast: vi.fn() }));
vi.mock('@/components/confirm-dialog', () => ({ confirmModal: vi.fn(async () => true) }));
vi.mock('@/components/ai-orb', () => ({ AiOrb: () => null }));
vi.mock('@/components/transcript-subtitle', () => ({ LiveTranscriptSubtitle: () => null }));
vi.mock('@/components/connection-status', () => ({ ConnectionStatus: () => null }));
vi.mock('@/components/audio-input-select', () => ({ AudioInputSelect: () => null }));

import { InterviewRoomShell } from '@/components/interview-room-shell';
import { useInterviewSessionStore } from '@/stores/interview-session-store';

function fire(event: string, payload: unknown) {
  (h.handlers.get(event) ?? []).forEach((handler) => handler(payload));
}

async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

const greeting = {
  questionId: 'g-1',
  turnId: 's-1:T0',
  questionText: 'Xin chào, mình là người phỏng vấn.',
  topic: 'greeting',
};

describe('InterviewRoomShell greeting', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    h.handlers.clear();
    h.fs.on = false;
    window.sessionStorage.clear();
    useInterviewSessionStore.getState().reset();
    Object.defineProperty(document, 'fullscreenEnabled', { configurable: true, get: () => true });
    Object.defineProperty(document, 'fullscreenElement', {
      configurable: true,
      get: () => (h.fs.on ? document.body : null),
    });
    Object.defineProperty(document.documentElement, 'requestFullscreen', {
      configurable: true,
      value: vi.fn(async () => {
        h.fs.on = true;
        document.dispatchEvent(new Event('fullscreenchange'));
      }),
    });
    h.api.getInterviewSessionCheckpoint.mockResolvedValue({
      session: { status: 'created' },
      attempts_remaining: 3,
    });
    h.api.startInterviewSession.mockResolvedValue({ ok: true });
    h.socketEmitWithAck.mockImplementation(async () => ({
      acknowledged: true,
      flushed: false,
      replayed: 'none',
    }));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('R-03 the greeting shows no Finish button and runs no silence clock, even after its TTS ends', async () => {
    render(<InterviewRoomShell sessionId="s-1" />);
    await advance(0);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'room.startInterview' }));
    });
    await advance(0);
    act(() => fire('session:question', greeting));
    await advance(0);
    const finish = () => screen.queryByRole('button', { name: 'room.support.finishAnswer' });

    expect(finish()).toBeNull();
    act(() => useInterviewSessionStore.getState().setTTSPlaying(true));
    act(() => useInterviewSessionStore.getState().setTTSPlaying(false));
    await advance(40_000);

    expect(finish()).toBeNull();
    expect(h.socketEmit.mock.calls.filter(([e]) => e === 'session:no_answer')).toHaveLength(0);
    expect(h.api.submitInterviewAnswer).not.toHaveBeenCalled();
    // The Ready button is the way forward.
    expect(screen.getByRole('button', { name: 'room.imReady' })).not.toBeNull();
  });
});
