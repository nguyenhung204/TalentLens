'use client';

import { memo, useEffect, useRef, useState, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import { useInterviewSession } from '@/hooks/use-interview-session';
import { useInterviewMedia } from '@/hooks/use-interview-media';
import { useProctorGuard, enterFullscreen } from '@/hooks/use-proctor-guard';
import { useFacePresence } from '@/hooks/use-face-presence';
import { useInterviewSessionStore } from '@/stores/interview-session-store';
import {
  endInterviewSession,
  resumeInterviewSession,
  startInterviewSession,
  getInterviewSessionCheckpoint,
} from '@/features/interviews/api';
import type { ResumeInterviewCheckpoint } from '@/features/interviews/types';
import { useI18n } from '@/lib/i18n';
import { deriveTurnPhase, orbStateForPhase } from '@/lib/interview/turn-state-machine';
import { AiOrb } from './ai-orb';
import { LiveTranscriptSubtitle } from './transcript-subtitle';
import { InterviewPausedOverlay } from './interview-paused-overlay';
import { ConnectionStatus } from './connection-status';
import { AudioInputSelect } from './audio-input-select';
import { showToast } from './toast-stack';
import { confirmModal } from './confirm-dialog';

/** Back-off before re-trying a failed media finalize (stop → manifest). */
const MEDIA_FINALIZE_RETRY_MS = 3000;

interface InterviewRoomShellProps {
  sessionId: string;
}

type RoomGate =
  | 'idle'
  | 'starting'
  | 'awaiting_fullscreen'
  | 'active'
  | 'paused'
  | 'forfeited'
  | 'completed'
  | 'system_failed';

export function InterviewRoomShell({ sessionId }: InterviewRoomShellProps) {
  const router = useRouter();
  const { t, locale } = useI18n();

  const connectionStatus = useInterviewSessionStore((s) => s.connectionStatus);
  const currentQuestion = useInterviewSessionStore((s) => s.currentQuestion);
  const currentQuestionIndex = useInterviewSessionStore((s) => s.currentQuestionIndex);
  // partialTranscript / transcriptHistory are read inside LiveTranscriptSubtitle
  // so STT partials do not re-render this whole room.
  const phase = useInterviewSessionStore((s) => s.phase);

  const [roomGate, setRoomGate] = useState<RoomGate>('idle');
  const [attemptsRemaining, setAttemptsRemaining] = useState(3);
  const [interruptReasons, setInterruptReasons] = useState<string[]>([]);
  const [resumeBusy, setResumeBusy] = useState(false);
  const [needsFullscreen, setNeedsFullscreen] = useState(false);
  const [readyEnabled, setReadyEnabled] = useState(false);
  const [readySent, setReadySent] = useState(false);
  const [endingBusy, setEndingBusy] = useState(false);
  const [mediaFinalizeRetry, setMediaFinalizeRetry] = useState(0);
  const [sessionLoaded, setSessionLoaded] = useState(false);
  const sessionStatusRef = useRef<string | null>(null);
  const gateStartedRef = useRef(false);
  const joinedSentRef = useRef(false);
  const mediaFinalizingRef = useRef(false);
  const mediaFinalizeRetryTimerRef = useRef<number | null>(null);

  const recordingOriginRef = useRef<number | null>(null);
  const pausedAccumRef = useRef(0);
  const pauseStartedRef = useRef<number | null>(null);

  const getRecordingElapsedMs = useCallback((): number | null => {
    if (recordingOriginRef.current == null) return null;
    if (pauseStartedRef.current != null) {
      // Frozen during proctor pause — MediaRecorder is not advancing.
      return Math.max(
        0,
        pauseStartedRef.current -
          recordingOriginRef.current -
          pausedAccumRef.current,
      );
    }
    return Math.max(
      0,
      performance.now() -
        recordingOriginRef.current -
        pausedAccumRef.current,
    );
  }, []);

  const {
    isPlaying,
    isRecording: micRecording,
    audioLevelSource,
    isClipping,
    audioInputs,
    selectedDeviceId,
    setAudioInputDevice,
    stopRecording: stopMic,
    stopPlayback,
    pauseIncomingAudio,
    resumeIncomingAudio,
    sendReady,
    sendJoined,
    submitCurrentAnswer,
    unlockAudio,
    syncRecordingClock,
  } = useInterviewSession({
    sessionId,
    autoStartMic: roomGate === 'active',
    getRecordingElapsedMs,
  });

  useEffect(() => {
    // Authoritative backend status determines initial gate.
    let mounted = true;
    getInterviewSessionCheckpoint(sessionId)
      .then((checkpoint) => {
        if (!mounted) return;
        setSessionLoaded(true);
        const status = checkpoint.session.status;
        sessionStatusRef.current = status;
        if (status === 'paused' || status === 'interviewing') {
          setAttemptsRemaining(checkpoint.attempts_remaining);
          setRoomGate('paused');
        } else if (status === 'forfeited') {
          setRoomGate('forfeited');
        } else if (
          status === 'completed' ||
          status === 'awaiting_media' ||
          status === 'evaluating'
        ) {
          setRoomGate('completed');
          router.push(`/interview/${sessionId}/complete`);
        } else if (status === 'system_failed') {
          setRoomGate('system_failed');
        } else {
          setRoomGate('idle');
        }
      })
      .catch(() => {
        if (!mounted) return;
        setSessionLoaded(true);
      });
    return () => {
      mounted = false;
    };
  }, [sessionId, router]);

  const pushRecordingClock = useCallback(() => {
    const elapsed = getRecordingElapsedMs();
    if (elapsed == null) return;
    syncRecordingClock(elapsed);
  }, [getRecordingElapsedMs, syncRecordingClock]);

  // Keep gateway extrapolation fresh so provisional tts_start_ms stays close
  // even before the audible playhead correction lands.
  useEffect(() => {
    if (roomGate !== 'active') return;
    pushRecordingClock();
    const id = window.setInterval(pushRecordingClock, 5_000);
    return () => window.clearInterval(id);
  }, [roomGate, pushRecordingClock]);

  const handleMicChange = useCallback(
    (deviceId: string) => {
      void setAudioInputDevice(deviceId).then((ok) => {
        if (ok) showToast(t('device.switched'), 'success', 2500);
        else showToast(t('device.disconnected'), 'error');
      });
    },
    [setAudioInputDevice, t],
  );

  // Warn (throttled) when the mic is clipping — a hot input distorts the audio
  // and makes STT hallucinate. The limiter tames the encoder, but hardware
  // clipping can only be fixed by the candidate lowering the mic gain.
  const lastClipWarnRef = useRef(0);
  useEffect(() => {
    if (!isClipping || roomGate !== 'active') return;
    const now = Date.now();
    if (now - lastClipWarnRef.current < 15000) return;
    lastClipWarnRef.current = now;
    showToast(t('mic.clipping'), 'error', 6000);
  }, [isClipping, roomGate, t]);

  const isTTSPlaying = useInterviewSessionStore((s) => s.isTTSPlaying);
  const isProcessing = useInterviewSessionStore((s) => s.isProcessing);
  const isConcluding = useInterviewSessionStore((s) => s.isConcluding);
  const isGreeting = currentQuestion?.topic === 'greeting';

  // Enable "I'm ready" when TTS finishes OR after 3s fallback (autoplay blocked / TTS failed).
  useEffect(() => {
    if (!isGreeting || readySent) {
      return;
    }
    setReadyEnabled(false);
    const timer = window.setTimeout(() => setReadyEnabled(true), 3000);
    return () => window.clearTimeout(timer);
  }, [isGreeting, currentQuestion?.questionId, readySent]);

  useEffect(() => {
    if (isGreeting && !isTTSPlaying && !readySent) {
      setReadyEnabled(true);
    }
  }, [isGreeting, isTTSPlaying, readySent]);

  useEffect(() => {
    if (!isGreeting) {
      setReadySent(false);
    }
  }, [isGreeting]);

  const {
    cameraStream,
    screenStream,
    startRecording: startMedia,
    stopRecording: stopMedia,
    finalizeManifest,
  } = useInterviewMedia({
    sessionId,
    questionIndex: currentQuestionIndex,
    onError: (msg) => showToast(msg, 'error'),
  });

  const stopAllAudio = useCallback(() => {
    pauseIncomingAudio();
    void stopMic();
  }, [pauseIncomingAudio, stopMic]);

  const handleInterrupt = useCallback(
    (result: { forfeited: boolean; attemptsRemaining: number; reasons: string[] }) => {
      setInterruptReasons(result.reasons);
      // attemptsRemaining < 0 means the interrupt API call failed and the
      // server-side count is unknown — keep the last known value.
      if (result.attemptsRemaining >= 0) {
        setAttemptsRemaining(result.attemptsRemaining);
      }
      setRoomGate(result.forfeited ? 'forfeited' : 'paused');
      stopAllAudio();
    },
    [stopAllAudio],
  );

  const { resetGuard, armFullscreenGrace } = useProctorGuard({
    sessionId,
    questionIndex: currentQuestionIndex,
    enabled: roomGate === 'active',
    screenStream,
    cameraStream,
    onInterrupt: handleInterrupt,
    onStopMedia: () => {
      if (pauseStartedRef.current == null) {
        pauseStartedRef.current = performance.now();
      }
      void stopMedia();
      stopAllAudio();
      // Optimistic pause: flip gate immediately so autoStartMic stops and the
      // pause modal can show before the interrupt HTTP round-trip finishes.
      setRoomGate((g) => (g === 'active' ? 'paused' : g));
    },
  });

  useFacePresence({
    sessionId,
    cameraStream,
    enabled: roomGate === 'active',
    questionIndex: currentQuestionIndex,
    locale: locale === 'vi' ? 'vi' : 'en',
  });

  const awaitingGreeting =
    (roomGate === 'active' || roomGate === 'starting') && !currentQuestion;

  const turnPhase = deriveTurnPhase({
    active: roomGate === 'active',
    ttsPlaying: isPlaying,
    processing: isProcessing || awaitingGreeting,
    recording: micRecording,
    greeting: isGreeting,
  });
  const aiState =
    turnPhase === 'idle' && (roomGate === 'starting' || awaitingGreeting)
      ? 'processing'
      : orbStateForPhase(turnPhase);

  const showListeningChrome =
    roomGate === 'active' && !isGreeting && !isPlaying && !isProcessing;

  /** AI greeting only after camera + entire-screen share + fullscreen are ready. */
  const beginInterviewAfterMedia = useCallback(async () => {
    if (!joinedSentRef.current) {
      joinedSentRef.current = true;
      try {
        await sendJoined();
      } catch {
        // Do not enable the microphone/active UI when Temporal did not accept
        // the joined signal. The user can retry from the failure state.
        joinedSentRef.current = false;
        setRoomGate('system_failed');
        useInterviewSessionStore.getState().failSession('system');
        showToast(t('interview.systemFailedDetail'), 'error');
        return false;
      }
    }
    // The mic is started by useInterviewSession's autoStartMic effect once the
    // gate is active — the single owner of mic start (a second start here
    // used to open two MediaRecorders and interleave WebM segments).
    setNeedsFullscreen(false);
    setRoomGate('active');
    return true;
  }, [sendJoined, t]);

  const handleResume = useCallback(async () => {
    if (resumeBusy) return;
    setResumeBusy(true);
    try {
      let checkpoint: ResumeInterviewCheckpoint;
      try {
        checkpoint = await resumeInterviewSession(sessionId);
      } catch (resumeErr) {
        // Authoritative reconciliation: never guess or fallback 400 -> start.
        try {
          const latest = await getInterviewSessionCheckpoint(sessionId);
          const status = latest.session.status;
          sessionStatusRef.current = status;
          if (status === 'interviewing') {
            // Already active / resumed: reconnect runtime resources.
            checkpoint = latest;
          } else if (status === 'paused') {
            setAttemptsRemaining(latest.attempts_remaining);
            setRoomGate('paused');
            showToast(t('toast.couldNotResume'), 'error');
            return;
          } else if (status === 'forfeited') {
            setRoomGate('forfeited');
            return;
          } else if (
            status === 'completed' ||
            status === 'awaiting_media' ||
            status === 'evaluating'
          ) {
            setRoomGate('completed');
            router.push(`/interview/${sessionId}/complete`);
            return;
          } else if (status === 'created' || status === 'system_failed') {
            setRoomGate(status === 'created' ? 'idle' : 'system_failed');
            return;
          } else {
            throw resumeErr;
          }
        } catch {
          throw resumeErr;
        }
      }

      setAttemptsRemaining(checkpoint.attempts_remaining);
      sessionStatusRef.current = checkpoint.session.status;
      resetGuard();
      gateStartedRef.current = false;
      // Unsuspend TTS as soon as the server accepts resume — before media
      // prompts — so a failed fullscreen request cannot leave audio latched.
      resumeIncomingAudio();
      await startMedia();
      if (recordingOriginRef.current == null) {
        recordingOriginRef.current = performance.now();
        pausedAccumRef.current = 0;
        pauseStartedRef.current = null;
      } else if (pauseStartedRef.current != null) {
        pausedAccumRef.current += performance.now() - pauseStartedRef.current;
        pauseStartedRef.current = null;
      }
      pushRecordingClock();
      armFullscreenGrace();
      await enterFullscreen();
      armFullscreenGrace();
      if (!document.fullscreenElement) {
        setNeedsFullscreen(true);
        setRoomGate('awaiting_fullscreen');
        return;
      }
      // Mic restarts via autoStartMic when the gate flips to active.
      setNeedsFullscreen(false);
      setRoomGate('active');
      setInterruptReasons([]);
    } catch {
      showToast(t('toast.couldNotResume'), 'error');
    } finally {
      setResumeBusy(false);
    }
  }, [
    resumeBusy,
    sessionId,
    resetGuard,
    resumeIncomingAudio,
    startMedia,
    pushRecordingClock,
    armFullscreenGrace,
    enterFullscreen,
    router,
    t,
  ]);

  const startRoom = useCallback(async () => {
    if (gateStartedRef.current) return;

    // A paused or already-interviewing session must NEVER call startInterviewSession.
    let currentStatus = sessionStatusRef.current;
    if (!currentStatus) {
      try {
        const cp = await getInterviewSessionCheckpoint(sessionId);
        currentStatus = cp.session.status;
        sessionStatusRef.current = currentStatus;
        if (cp.attempts_remaining != null) {
          setAttemptsRemaining(cp.attempts_remaining);
        }
      } catch {
        // Fall back to attempting start under domain rules
      }
    }
    if (currentStatus === 'paused' || currentStatus === 'interviewing') {
      await handleResume();
      return;
    }
    if (currentStatus === 'forfeited') {
      setRoomGate('forfeited');
      return;
    }
    if (
      currentStatus === 'completed' ||
      currentStatus === 'awaiting_media' ||
      currentStatus === 'evaluating'
    ) {
      setRoomGate('completed');
      router.push(`/interview/${sessionId}/complete`);
      return;
    }

    gateStartedRef.current = true;
    // Unlock AudioContext inside the user gesture before permission prompts.
    unlockAudio();
    setRoomGate('starting');
    try {
      const startResult = await startInterviewSession(sessionId);
      if (!startResult.ok) {
        const msg = startResult.message ?? '';
        // If the session was paused concurrently, route to resume flow.
        if (startResult.status === 400 && /paused/i.test(msg)) {
          sessionStatusRef.current = 'paused';
          setRoomGate('paused');
          gateStartedRef.current = false;
          return;
        }
        // Infra still down — show retry overlay (do not treat as completed).
        if (
          startResult.status === 503 ||
          /unavailable|temporarily/i.test(msg)
        ) {
          setRoomGate('system_failed');
          useInterviewSessionStore.getState().failSession('system');
          showToast(t('interview.systemFailedDetail'), 'error');
          return;
        }
        if (
          startResult.status === 400 &&
          /forfeited|completed/i.test(msg)
        ) {
          showToast(msg, 'error');
          setRoomGate('idle');
          gateStartedRef.current = false;
          return;
        }
        throw new Error(msg || 'Could not start interview');
      }
      // Screen share first (user request), then fullscreen. If the browser
      // drops fullscreen after the share prompt, block until they re-enter —
      // and do NOT signal joined / start TTS until then.
      await startMedia();
      if (recordingOriginRef.current == null) {
        recordingOriginRef.current = performance.now();
        pausedAccumRef.current = 0;
        pauseStartedRef.current = null;
      } else if (pauseStartedRef.current != null) {
        pausedAccumRef.current += performance.now() - pauseStartedRef.current;
        pauseStartedRef.current = null;
      }
      pushRecordingClock();
      armFullscreenGrace();
      await enterFullscreen();
      armFullscreenGrace();
      if (!document.fullscreenElement) {
        setNeedsFullscreen(true);
        setRoomGate('awaiting_fullscreen');
        return;
      }
      await beginInterviewAfterMedia();
    } catch (e) {
      gateStartedRef.current = false;
      joinedSentRef.current = false;
      setRoomGate('idle');
      if (document.fullscreenElement) {
        void document.exitFullscreen().catch(() => {});
      }
      showToast(
        e instanceof Error && e.message === 'ENTIRE_SCREEN_REQUIRED'
          ? t('toast.shareEntireScreen')
          : t('toast.couldNotStartRecording'),
        'error',
      );
    }
  }, [
    sessionId,
    handleResume,
    startMedia,
    unlockAudio,
    beginInterviewAfterMedia,
    armFullscreenGrace,
    pushRecordingClock,
    router,
    t,
  ]);

  const handleReady = useCallback(async () => {
    if (readySent) return;
    setReadySent(true);
    // Barge-in only: stop greeting audio without latching proctor-pause.
    // pauseIncomingAudio() would leave TTS suspended and drop Q1 speech
    // (fullscreen → "only listens"). Gateway cancelTTS on session:ready
    // drops in-flight greeting chunks server-side.
    stopPlayback();
    try {
      await sendReady();
    } catch {
      // Preserve a retry path when the workflow did not accept the signal.
      setReadySent(false);
      showToast(t('interview.systemFailedDetail'), 'error');
    }
  }, [readySent, sendReady, stopPlayback, t]);

  const handleEnterFullscreen = useCallback(async () => {
    const ok = await enterFullscreen();
    if (!ok || !document.fullscreenElement) return;
    armFullscreenGrace();
    if (roomGate === 'awaiting_fullscreen') {
      try {
        await beginInterviewAfterMedia();
      } catch {
        showToast(t('toast.couldNotStartRecording'), 'error');
        setRoomGate('idle');
        gateStartedRef.current = false;
        joinedSentRef.current = false;
      }
      return;
    }
    setNeedsFullscreen(false);
  }, [roomGate, beginInterviewAfterMedia, armFullscreenGrace, t]);

  const handleEndInterview = useCallback(async () => {
    const confirmed = await confirmModal({
      title: t('room.leaveEarlyConfirm'),
      description: t('common.leaveRoomPrompt'),
      confirmText: t('common.confirm'),
      cancelText: t('common.cancel'),
      variant: 'destructive',
    });
    if (!confirmed) return;
    setEndingBusy(true);
    try {
      await endInterviewSession(sessionId);
      showToast(t('toast.leavingInterview'), 'info');
    } catch {
      showToast(t('toast.couldNotLeave'), 'error');
      setEndingBusy(false);
    }
  }, [sessionId, t]);

  useEffect(() => {
    if (
      phase !== 'completed' ||
      roomGate !== 'active' ||
      mediaFinalizingRef.current
    ) {
      return;
    }
    mediaFinalizingRef.current = true;

    void (async () => {
      try {
        await stopMedia();
        await stopMic();
        await finalizeManifest();
        setRoomGate('completed');
        router.push(`/interview/${sessionId}/complete`);
      } catch {
        // Keep the room open and retry the original media blobs. Navigating
        // away here used to turn a short network outage into a lost recording.
        showToast(t('toast.mediaSyncRetry'), 'warning', 5000);
        mediaFinalizeRetryTimerRef.current = window.setTimeout(() => {
          mediaFinalizeRetryTimerRef.current = null;
          mediaFinalizingRef.current = false;
          setMediaFinalizeRetry((value) => value + 1);
        }, MEDIA_FINALIZE_RETRY_MS);
      }
    })();
  }, [
    phase,
    roomGate,
    stopMedia,
    stopMic,
    finalizeManifest,
    router,
    sessionId,
    t,
    mediaFinalizeRetry,
  ]);

  // Unmount-only: a pending finalize retry must not set state on a dead room.
  useEffect(() => {
    return () => {
      if (mediaFinalizeRetryTimerRef.current != null) {
        window.clearTimeout(mediaFinalizeRetryTimerRef.current);
        mediaFinalizeRetryTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (phase === 'failed') {
      void (async () => {
        await stopMedia();
        await stopMic();
        setRoomGate('system_failed');
      })();
    }
  }, [phase, stopMedia, stopMic]);

  return (
    <div className="relative flex h-[calc(100vh-3.5rem)] flex-col overflow-hidden bg-background">
      {/* Ambient depth for the interview stage (not the HR product shell). */}
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 -z-10"
        style={{
          background:
            'radial-gradient(60% 50% at 50% 38%, rgba(13,148,136,0.10) 0%, rgba(13,148,136,0) 70%)',
        }}
      />

      {/* Top bar */}
      <div className="flex shrink-0 items-center justify-between border-b border-foreground/8 px-6 py-3">
        <div className="flex items-center gap-2.5">
          <span className="flex h-6 w-6 items-center justify-center rounded-md bg-accent/12 text-accent">
            <span className="h-2 w-2 rounded-full bg-accent" />
          </span>
          <span className="text-xs font-medium text-foreground">
            TalentLens
          </span>
          <span className="text-xs text-muted">
            {isGreeting
              ? `· ${t('room.welcome')}`
              : `· ${t('room.question', { index: currentQuestionIndex })}`}
          </span>
        </div>
        <div className="flex items-center gap-3">
          {roomGate === 'active' && audioInputs.length > 0 && (
            <div className="max-w-[11rem] sm:max-w-[14rem]">
              <AudioInputSelect
                devices={audioInputs}
                selectedDeviceId={selectedDeviceId}
                onChange={handleMicChange}
                id="room-audio-input"
                className="[&>span]:sr-only"
              />
            </div>
          )}
          {roomGate === 'active' && !endingBusy && !isConcluding && phase !== 'completed' && (
            <button
              type="button"
              disabled={endingBusy}
              onClick={() => void handleEndInterview()}
              className="text-xs text-muted/70 underline-offset-2 hover:text-muted hover:underline disabled:cursor-not-allowed disabled:opacity-50"
            >
              {t('room.leaveEarly')}
            </button>
          )}
          <ConnectionStatus status={connectionStatus} />
        </div>
      </div>

      {/* Interview center stage */}
      <div className="flex flex-1 flex-col items-center justify-center gap-8 px-4">
        <AiOrb state={aiState} levelSource={audioLevelSource} />

        {currentQuestion && (
          <div
            className={
              isGreeting
                ? 'mx-auto max-w-xl rounded-2xl border border-border/60 bg-surface/60 px-6 py-5 text-center backdrop-blur-sm'
                : 'max-w-xl text-center'
            }
          >
            <p
              className={
                isGreeting
                  ? 'text-base leading-relaxed text-foreground'
                  : 'text-sm leading-relaxed text-muted'
              }
            >
              {currentQuestion.questionText}
            </p>
          </div>
        )}

        {isGreeting && roomGate === 'active' && (
          <button
            type="button"
            disabled={!readyEnabled || readySent}
            onClick={handleReady}
            className="rounded-md bg-accent px-6 py-2.5 text-sm font-medium text-white shadow-sm transition-colors hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-50"
          >
            {readySent ? t('room.starting') : t('room.imReady')}
          </button>
        )}

        <LiveTranscriptSubtitle
          thinking={isProcessing && !isPlaying}
          listening={showListeningChrome}
        />
        {showListeningChrome && (
          <button
            type="button"
            onClick={() => void submitCurrentAnswer()}
            className="rounded-md bg-accent px-5 py-2 text-sm font-medium text-white shadow-sm transition-colors hover:bg-accent-hover"
          >
            {locale === 'vi' ? 'Xong, gửi câu trả lời' : 'Finish answer'}
          </button>
        )}
      </div>

      {/* Camera PiP */}
      {cameraStream && roomGate === 'active' && (
        <CameraPip stream={cameraStream} />
      )}

      {/* Start gate */}
      {roomGate === 'idle' && (
        <div className="fixed inset-0 z-30 flex items-center justify-center bg-background/90">
          <div className="max-w-md rounded-lg border border-border bg-surface p-8 text-center">
            <h2 className="text-lg font-semibold">{t('room.readyTitle')}</h2>
            <p className="mt-2 text-sm text-muted">
              {t('interview.startGateDetail')}
            </p>
            <button
              type="button"
              disabled={!sessionLoaded}
              onClick={() => void startRoom()}
              className="mt-6 rounded-md bg-accent px-6 py-2.5 text-sm font-medium text-white hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-50"
            >
              {!sessionLoaded ? t('common.loading') : t('room.startInterview')}
            </button>
          </div>
        </div>
      )}

      {/* Fullscreen gate: shown when share/media succeeded but fullscreen did
          not stick. AI has not been signaled yet (awaiting_fullscreen), or
          fullscreen was lost while active. */}
      {(roomGate === 'awaiting_fullscreen' ||
        (roomGate === 'active' && needsFullscreen)) && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-background/95 backdrop-blur-sm">
          <div className="mx-4 max-w-md rounded-lg border border-border bg-surface p-8 text-center shadow-lg">
            <h2 className="text-lg font-semibold text-foreground">
              {t('interview.fullscreenRequiredTitle')}
            </h2>
            <p className="mt-2 text-sm text-muted">
              {t('interview.fullscreenRequiredDetail')}
            </p>
            <button
              type="button"
              onClick={() => void handleEnterFullscreen()}
              className="mt-6 w-full rounded-md bg-accent px-4 py-2.5 text-sm font-medium text-white hover:bg-accent-hover"
            >
              {t('interview.fullscreenButton')}
            </button>
          </div>
        </div>
      )}

      {(roomGate === 'paused' || roomGate === 'forfeited') && (
        <InterviewPausedOverlay
          forfeited={roomGate === 'forfeited'}
          attemptsRemaining={attemptsRemaining}
          reasons={interruptReasons}
          onResume={() => void handleResume()}
          onExit={() => router.push('/')}
          busy={resumeBusy}
        />
      )}

      {roomGate === 'system_failed' && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-background/95 backdrop-blur-sm">
          <div className="mx-4 max-w-md rounded-lg border border-border bg-surface p-8 text-center shadow-lg">
            <h2 className="text-lg font-semibold text-foreground">
              {t('interview.systemFailedTitle')}
            </h2>
            <p className="mt-2 text-sm text-muted">
              {t('interview.systemFailedDetail')}
            </p>
            <p className="mt-3 text-xs text-muted">
              {t('interview.systemFailedHint')}
            </p>
            <button
              type="button"
              onClick={() => router.push('/')}
              className="mt-6 w-full rounded-md border border-border bg-surface px-4 py-2.5 text-sm font-medium text-foreground hover:bg-foreground/5"
            >
              {t('interview.exitButton')}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

const CAMERA_PIP_STYLE = { transform: 'scaleX(-1)' } as const;

/**
 * Memoised camera picture-in-picture: re-renders only when the stream object
 * changes, never on room state churn.
 */
const CameraPip = memo(function CameraPip({ stream }: { stream: MediaStream }) {
  // Callback ref: the <video> element only mounts once roomGate becomes
  // 'active', which happens after cameraStream is set — so a plain useEffect
  // keyed on cameraStream would run before the element exists and never
  // attach the stream.
  const attachCameraVideo = useCallback(
    (el: HTMLVideoElement | null) => {
      if (el && el.srcObject !== stream) {
        el.srcObject = stream;
      }
    },
    [stream],
  );
  return (
    <div className="pointer-events-none fixed bottom-6 right-6 z-40 overflow-hidden rounded-lg border-2 border-accent/30 shadow-lg">
      <video
        ref={attachCameraVideo}
        autoPlay
        muted
        playsInline
        className="h-56 w-80 object-cover mirror"
        style={CAMERA_PIP_STYLE}
      />
    </div>
  );
});
