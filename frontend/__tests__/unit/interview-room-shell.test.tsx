/**
 * Characterization tests for InterviewRoomShell's gate lifecycle:
 * permissions/media → fullscreen → active → paused/resume, plus the
 * completed/failed media finalize paths. Hooks are mocked at the boundary.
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

function lastAutoStartMic() {
  return h.sessionOptions[h.sessionOptions.length - 1]?.autoStartMic;
}

async function renderRoom() {
  render(<InterviewRoomShell sessionId="s-1" />);
  await waitFor(() => expect(h.api.getInterviewSessionCheckpoint).toHaveBeenCalled());
}

async function startFromIdleGate() {
  await renderRoom();
  const start = await screen.findByRole('button', { name: 'room.startInterview' });
  await act(async () => {
    fireEvent.click(start);
  });
}

describe('InterviewRoomShell gates', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.sessionOptions.length = 0;
    h.proctor.options = null;
    h.state.fullscreen = false;
    // jsdom has no Fullscreen API; desktop browsers report it as enabled.
    Object.defineProperty(document, 'fullscreenEnabled', {
      configurable: true,
      get: () => true,
    });
    Object.defineProperty(document, 'fullscreenElement', {
      configurable: true,
      get: () => (h.state.fullscreen ? document.body : null),
    });
    h.enterFullscreen.mockImplementation(async () => {
      h.state.fullscreen = true;
      return true;
    });
    h.api.getInterviewSessionCheckpoint.mockResolvedValue(checkpoint('created'));
    h.api.startInterviewSession.mockResolvedValue({ ok: true });
    h.api.resumeInterviewSession.mockResolvedValue(checkpoint('interviewing', 2));
    h.api.endInterviewSession.mockResolvedValue(undefined);
    h.session.sendJoined.mockImplementation(async () => undefined);
    h.media.finalizeManifest.mockImplementation(async () => undefined);
    useInterviewSessionStore.getState().reset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  // R-02 starting -> fullscreen -> joined exactly once -> active, mic on
  it('start → media → fullscreen → joined → active (mic auto-start)', async () => {
    await startFromIdleGate();
    expect(h.session.unlockAudio).toHaveBeenCalled();
    expect(h.api.startInterviewSession).toHaveBeenCalledWith('s-1');
    expect(h.media.startRecording).toHaveBeenCalled();
    expect(h.enterFullscreen).toHaveBeenCalled();
    expect(h.session.sendJoined).toHaveBeenCalledTimes(1);
    expect(h.session.syncRecordingClock).toHaveBeenCalled();
    await waitFor(() => expect(lastAutoStartMic()).toBe(true));
    expect(h.proctor.options?.enabled).toBe(true);
  });

  it('blocks at the fullscreen gate until fullscreen is entered', async () => {
    h.enterFullscreen.mockImplementationOnce(async () => false);
    await startFromIdleGate();
    expect(h.session.sendJoined).not.toHaveBeenCalled();
    expect(lastAutoStartMic()).toBe(false);

    const button = await screen.findByRole('button', { name: 'interview.fullscreenButton' });
    await act(async () => {
      fireEvent.click(button);
    });
    expect(h.session.sendJoined).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(lastAutoStartMic()).toBe(true));
  });

  it('no element fullscreen (iPhone): skips the fullscreen gate and flags the session', async () => {
    Object.defineProperty(document, 'fullscreenEnabled', {
      configurable: true,
      get: () => false,
    });
    await startFromIdleGate();
    expect(h.enterFullscreen).not.toHaveBeenCalled();
    expect(h.reporter.reportCaptureFlag).toHaveBeenCalledWith('fullscreen_unavailable');
    expect(h.session.sendJoined).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(lastAutoStartMic()).toBe(true));
  });

  it('acquires media before POST /start and releases it when start is refused', async () => {
    const acquired = { camera: {}, screen: null, flags: [] };
    const order: string[] = [];
    const acquireStreams = vi.fn(() => {
      order.push('acquire');
      return Promise.resolve(acquired);
    });
    const releaseStreams = vi.fn();
    Object.assign(h.media, { acquireStreams, releaseStreams });
    h.api.startInterviewSession.mockImplementation(async () => {
      order.push('start');
      return { ok: false, status: 409, message: 'Session paused', code: 'SESSION_PAUSED' };
    });
    try {
      await startFromIdleGate();
      expect(order[0]).toBe('acquire');
      await waitFor(() => expect(releaseStreams).toHaveBeenCalledWith(acquired));
      expect(h.media.startRecording).not.toHaveBeenCalled();
    } finally {
      Object.assign(h.media, { acquireStreams: undefined, releaseStreams: undefined });
    }
  });

  // R-55 joined rejected -> system_failed overlay
  it('a rejected joined signal shows the system-failed overlay', async () => {
    h.session.sendJoined.mockRejectedValueOnce(new Error('nack'));
    await startFromIdleGate();
    expect(await screen.findByText('interview.systemFailedTitle')).toBeTruthy();
    expect(useInterviewSessionStore.getState().phase).toBe('failed');
    expect(lastAutoStartMic()).toBe(false);
  });

  // R-01 start refused (capacity) -> start gate + toast, no second start
  it('capacity full returns to the start gate with a toast', async () => {
    h.api.startInterviewSession.mockResolvedValue({
      ok: false,
      status: 503,
      code: 'CAPACITY_FULL',
      retryAfterSec: 12,
    });
    await startFromIdleGate();
    expect(h.showToast).toHaveBeenCalledWith('interview.capacityFull', 'error');
    expect(await screen.findByRole('button', { name: 'room.startInterview' })).toBeTruthy();
    expect(h.media.startRecording).not.toHaveBeenCalled();
    expect(h.api.startInterviewSession).toHaveBeenCalledTimes(1);
  });

  // R-01 start refused (503) -> system_failed
  it('a 503 start shows the system-failed overlay', async () => {
    h.api.startInterviewSession.mockResolvedValue({ ok: false, status: 503, message: '' });
    await startFromIdleGate();
    expect(await screen.findByText('interview.systemFailedTitle')).toBeTruthy();
  });

  it('a media failure resets to idle with a toast', async () => {
    h.media.startRecording.mockRejectedValueOnce(new Error('ENTIRE_SCREEN_REQUIRED'));
    await startFromIdleGate();
    expect(h.showToast).toHaveBeenCalledWith('toast.shareEntireScreen', 'error');
    expect(await screen.findByRole('button', { name: 'room.startInterview' })).toBeTruthy();
  });

  it('a completed session redirects to the complete page', async () => {
    h.api.getInterviewSessionCheckpoint.mockResolvedValue(checkpoint('evaluating'));
    await renderRoom();
    await waitFor(() => expect(h.push).toHaveBeenCalledWith('/interview/s-1/complete'));
  });

  it('a paused session resumes through the paused overlay', async () => {
    h.api.getInterviewSessionCheckpoint.mockResolvedValue(checkpoint('paused', 2));
    await renderRoom();
    const resume = await screen.findByRole('button', { name: 'interview.resumeButton' });
    await act(async () => {
      fireEvent.click(resume);
    });
    expect(h.api.resumeInterviewSession).toHaveBeenCalledWith('s-1');
    expect(h.api.startInterviewSession).not.toHaveBeenCalled();
    expect(h.proctor.resetGuard).toHaveBeenCalled();
    expect(h.session.resumeIncomingAudio).toHaveBeenCalled();
    expect(h.media.startRecording).toHaveBeenCalled();
    await waitFor(() => expect(lastAutoStartMic()).toBe(true));
  });

  // R-39 third terminal violation -> forfeited overlay, no continue button
  it('a proctor interrupt pauses the room and stops audio; forfeit shows forfeited', async () => {
    await startFromIdleGate();
    await waitFor(() => expect(lastAutoStartMic()).toBe(true));

    act(() => h.proctor.options?.onStopMedia());
    expect(h.media.stopRecording).toHaveBeenCalled();
    expect(h.session.pauseIncomingAudio).toHaveBeenCalled();
    expect(lastAutoStartMic()).toBe(false);

    act(() =>
      h.proctor.options?.onInterrupt({ forfeited: false, attemptsRemaining: 1, reasons: ['tab'] }),
    );
    expect(await screen.findByText('interview.pausedTitle')).toBeTruthy();

    act(() =>
      h.proctor.options?.onInterrupt({ forfeited: true, attemptsRemaining: 0, reasons: [] }),
    );
    expect(await screen.findByText('interview.forfeitedTitle')).toBeTruthy();
    // R-39: forfeited has no way back: no continue button, room stays closed.
    expect(screen.queryByRole('button', { name: 'interview.resumeButton' })).toBeNull();
    expect(lastAutoStartMic()).toBe(false);
  });

  it('phase completed while active finalizes media then navigates', async () => {
    await startFromIdleGate();
    await waitFor(() => expect(lastAutoStartMic()).toBe(true));
    await act(async () => useInterviewSessionStore.getState().completeSession());
    await waitFor(() => expect(h.push).toHaveBeenCalledWith('/interview/s-1/complete'));
    expect(h.media.stopRecording).toHaveBeenCalled();
    expect(h.session.stopRecording).toHaveBeenCalled();
    expect(h.media.finalizeManifest).toHaveBeenCalledTimes(1);
  });

  it('a failed finalize keeps the room open and retries after a back-off', async () => {
    await startFromIdleGate();
    await waitFor(() => expect(lastAutoStartMic()).toBe(true));
    vi.useFakeTimers();
    h.media.finalizeManifest.mockRejectedValueOnce(new Error('offline'));
    await act(async () => useInterviewSessionStore.getState().completeSession());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(h.showToast).toHaveBeenCalledWith('toast.mediaSyncRetry', 'warning', 5000);
    expect(h.push).not.toHaveBeenCalled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    expect(h.media.finalizeManifest).toHaveBeenCalledTimes(2);
    expect(h.push).toHaveBeenCalledWith('/interview/s-1/complete');
  });

  it('phase failed stops media and shows the system-failed overlay', async () => {
    await startFromIdleGate();
    await act(async () => useInterviewSessionStore.getState().failSession('system'));
    expect(await screen.findByText('interview.systemFailedTitle')).toBeTruthy();
    expect(h.media.stopRecording).toHaveBeenCalled();
  });
});

describe('InterviewRoomShell active controls', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.sessionOptions.length = 0;
    h.state.fullscreen = false;
    h.enterFullscreen.mockImplementation(async () => {
      h.state.fullscreen = true;
      return true;
    });
    h.api.getInterviewSessionCheckpoint.mockResolvedValue(checkpoint('created'));
    h.api.startInterviewSession.mockResolvedValue({ ok: true });
    h.api.endInterviewSession.mockResolvedValue(undefined);
    h.session.sendJoined.mockImplementation(async () => undefined);
    useInterviewSessionStore.getState().reset();
  });

  // R-03 greeting: no Finish button, Ready sends `ready` once
  it('greeting shows "I\'m ready" which barges in and sends ready', async () => {
    await startFromIdleGate();
    act(() =>
      useInterviewSessionStore.getState().addQuestion({
        questionId: 'g',
        turnId: 't-g',
        questionText: 'Welcome',
        receivedAt: 0,
        topic: 'greeting',
      }),
    );
    const ready = await screen.findByRole('button', { name: 'room.imReady' });
    // Locked until the greeting audio has played through.
    expect((ready as HTMLButtonElement).disabled).toBe(true);
    act(() => useInterviewSessionStore.getState().setTTSPlaying(true));
    act(() => useInterviewSessionStore.getState().setTTSPlaying(false));
    await waitFor(() => expect((ready as HTMLButtonElement).disabled).toBe(false));
    await act(async () => {
      fireEvent.click(ready);
    });
    expect(h.session.stopPlayback).toHaveBeenCalled();
    expect(h.session.sendReady).toHaveBeenCalledTimes(1);
  });

  // R-52 leave early -> confirm -> end -> complete
  it('listening chrome submits the answer; leave early ends the session', async () => {
    await startFromIdleGate();
    act(() =>
      useInterviewSessionStore.getState().addQuestion({
        questionId: 'q',
        turnId: 't-q',
        questionText: 'Question',
        receivedAt: 0,
        topic: 'technical',
      }),
    );
    const finish = await screen.findByRole('button', { name: 'room.support.finishAnswer' });
    fireEvent.click(finish);
    expect(h.session.submitCurrentAnswer).toHaveBeenCalled();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'room.leaveEarly' }));
    });
    expect(h.confirmModal).toHaveBeenCalled();
    expect(h.api.endInterviewSession).toHaveBeenCalledWith('s-1');
  });
});
