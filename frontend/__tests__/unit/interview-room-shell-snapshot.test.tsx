/**
 * DOM snapshots of InterviewRoomShell per gate, recorded before extracting the
 * top bar / stage / mic-warning hook. Behaviour lives in interview-room-shell.test.tsx.
 */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => {
  const state = { fullscreen: false };
  const push = vi.fn();
  return {
    state,
    push,
    // Stable identities, as in the real Next router / i18n provider.
    router: { push },
    i18n: { t: (key: string) => key, locale: 'en' },
    session: {
      isPlaying: false,
      isRecording: false,
      audioLevelSource: { subscribe: () => () => undefined, getSnapshot: () => 0 },
      isClipping: false,
      audioInputs: [] as unknown[],
      selectedDeviceId: null,
      setAudioInputDevice: vi.fn(async () => true),
      stopRecording: vi.fn(async () => undefined),
      stopPlayback: vi.fn(),
      pauseIncomingAudio: vi.fn(),
      resumeIncomingAudio: vi.fn(),
      sendReady: vi.fn(async () => undefined),
      sendJoined: vi.fn<() => Promise<void>>(async () => undefined),
      submitCurrentAnswer: vi.fn(async () => true),
      unlockAudio: vi.fn(),
      syncRecordingClock: vi.fn(),
    },
    sessionOptions: [] as Array<{ autoStartMic?: boolean }>,
    media: {
      cameraStream: null,
      screenStream: null,
      startRecording: vi.fn(async () => undefined),
      stopRecording: vi.fn(async () => undefined),
      finalizeManifest: vi.fn<() => Promise<void>>(async () => undefined),
    },
    proctor: {
      resetGuard: vi.fn(),
      armFullscreenGrace: vi.fn(),
      options: null as null | {
        enabled: boolean;
        onInterrupt: (r: {
          forfeited: boolean;
          attemptsRemaining: number;
          reasons: string[];
        }) => void;
        onStopMedia: () => void;
      },
    },
    enterFullscreen: vi.fn(async () => {
      state.fullscreen = true;
      return true;
    }),
    api: {
      getInterviewSessionCheckpoint: vi.fn<(...a: unknown[]) => Promise<unknown>>(),
      startInterviewSession: vi.fn<(...a: unknown[]) => Promise<unknown>>(),
      resumeInterviewSession: vi.fn<(...a: unknown[]) => Promise<unknown>>(),
      endInterviewSession: vi.fn<(...a: unknown[]) => Promise<unknown>>(),
    },
    showToast: vi.fn(),
    confirmModal: vi.fn(async () => true),
    reporter: {
      reporter: null,
      reportCaptureFlag: vi.fn(),
      reportMicSignal: vi.fn(),
    },
  };
});

vi.mock('next/navigation', () => ({ useRouter: () => h.router }));
vi.mock('@/hooks/use-interview-session', () => ({
  useInterviewSession: (options: { autoStartMic?: boolean }) => {
    h.sessionOptions.push(options);
    return h.session;
  },
}));
vi.mock('@/hooks/use-interview-media', () => ({ useInterviewMedia: () => h.media }));
vi.mock('@/hooks/use-proctor-guard', () => ({
  useProctorGuard: (options: typeof h.proctor.options) => {
    h.proctor.options = options;
    return { resetGuard: h.proctor.resetGuard, armFullscreenGrace: h.proctor.armFullscreenGrace };
  },
  enterFullscreen: h.enterFullscreen,
}));
vi.mock('@/hooks/use-face-presence', () => ({ useFacePresence: () => undefined }));
vi.mock('@/lib/proctoring/use-proctor-reporter', () => ({
  useProctorReporter: () => h.reporter,
}));
vi.mock('@/features/interviews/api', () => h.api);
vi.mock('@/lib/i18n', () => ({
  useI18n: () => h.i18n,
}));
vi.mock('@/components/toast-stack', () => ({ showToast: h.showToast }));
vi.mock('@/components/confirm-dialog', () => ({ confirmModal: h.confirmModal }));
vi.mock('@/components/ai-orb', () => ({ AiOrb: ({ state }: { state: string }) => <div data-testid="orb">{state}</div> }));
vi.mock('@/components/transcript-subtitle', () => ({ LiveTranscriptSubtitle: () => null }));
vi.mock('@/components/connection-status', () => ({ ConnectionStatus: () => null }));
vi.mock('@/components/audio-input-select', () => ({ AudioInputSelect: () => null }));

import { InterviewRoomShell } from '@/components/interview-room-shell';
import { useInterviewSessionStore } from '@/stores/interview-session-store';


function checkpoint(status: string, attempts = 3) {
  return { session: { status }, attempts_remaining: attempts };
}

async function renderRoom() {
  const view = render(<InterviewRoomShell sessionId="s-1" />);
  await waitFor(() => expect(h.api.getInterviewSessionCheckpoint).toHaveBeenCalled());
  return view;
}

describe('InterviewRoomShell DOM snapshots', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.sessionOptions.length = 0;
    h.state.fullscreen = false;
    Object.defineProperty(document, 'fullscreenEnabled', { configurable: true, get: () => true });
    Object.defineProperty(document, 'fullscreenElement', {
      configurable: true,
      get: () => (h.state.fullscreen ? document.body : null),
    });
    h.enterFullscreen.mockImplementation(async () => {
      h.state.fullscreen = true;
      return true;
    });
    h.api.startInterviewSession.mockResolvedValue({ ok: true });
    h.session.audioInputs = [];
    useInterviewSessionStore.getState().reset();
  });

  afterEach(() => {
    sessionStorage.clear();
  });

  it('idle start gate', async () => {
    h.api.getInterviewSessionCheckpoint.mockResolvedValue(checkpoint('created'));
    const view = await renderRoom();
    await screen.findByRole('button', { name: 'room.startInterview' });
    expect(view.container.innerHTML).toMatchSnapshot();
  });

  it('paused overlay', async () => {
    h.api.getInterviewSessionCheckpoint.mockResolvedValue(checkpoint('paused', 2));
    const view = await renderRoom();
    await waitFor(() => expect(view.container.innerHTML).toContain('interview.pausedTitle'));
    expect(view.container.innerHTML).toMatchSnapshot();
  });

  it('system failed overlay', async () => {
    h.api.getInterviewSessionCheckpoint.mockResolvedValue(checkpoint('system_failed'));
    const view = await renderRoom();
    await waitFor(() => expect(view.container.innerHTML).not.toContain('room.startInterview'));
    expect(view.container.innerHTML).toMatchSnapshot();
  });

  it('active room: question, leave early, greeting ready button', async () => {
    h.api.getInterviewSessionCheckpoint.mockResolvedValue(checkpoint('created'));
    h.session.audioInputs = [{ deviceId: 'd1', label: 'Mic' }];
    const view = await renderRoom();
    const start = await screen.findByRole('button', { name: 'room.startInterview' });
    await act(async () => {
      fireEvent.click(start);
    });
    await waitFor(() => expect(h.session.sendJoined).toHaveBeenCalled());
    act(() => {
      useInterviewSessionStore.getState().addQuestion({
        questionId: 'q1',
        turnId: 't-1',
        questionText: 'Hello there',
        receivedAt: 0,
        topic: 'greeting',
      });
    });
    await screen.findByText('Hello there');
    expect(view.container.innerHTML.replace(/\d{1,2}:\d{2}/g, 'MM:SS')).toMatchSnapshot();
  });
});
