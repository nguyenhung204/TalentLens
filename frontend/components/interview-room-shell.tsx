'use client';

import { useEffect, useRef, useState, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import { useInterviewSession } from '@/hooks/use-interview-session';
import { useInterviewMedia } from '@/hooks/use-interview-media';
import { useProctorGuard } from '@/hooks/use-proctor-guard';
import { useFacePresence } from '@/hooks/use-face-presence';
import { useRecordingTimeline } from '@/hooks/interview-room/use-recording-timeline';
import { useGreetingReady } from '@/hooks/interview-room/use-greeting-ready';
import { useRoomGateActions } from '@/hooks/interview-room/use-room-gate-actions';
import { useRoomMediaFinalize } from '@/hooks/interview-room/use-room-media-finalize';
import { useIdleDisconnect } from '@/hooks/interview-room/use-idle-disconnect';
import {
  DEVICE_SWITCHED_TOAST_MS,
  useMicWarnings,
} from '@/hooks/interview-room/use-mic-warnings';
import type { ServerInterruptPayload } from '@/hooks/interview-session/use-session-socket-events';
import { interruptInterview } from '@/features/interviews/api';
import type { RoomGate } from '@/hooks/interview-room/types';
import { useProctorReporter } from '@/lib/proctoring/use-proctor-reporter';
import { isScreenRequiredFor } from '@/lib/browser-capabilities';
import { useInterviewSessionStore } from '@/stores/interview-session-store';
import {
  endInterviewSession,
  getInterviewSessionCheckpoint,
} from '@/features/interviews/api';
import { useI18n } from '@/lib/i18n';
import { deriveTurnPhase, orbStateForPhase } from '@/lib/interview/turn-state-machine';
import { InterviewPausedOverlay } from './interview-paused-overlay';
import { forfeitReasons, IDLE_REASON } from '@/lib/interview/forfeit-reason';
import { AudioResumePrompt } from './audio-resume-prompt';
import { useThinkingFiller } from '@/hooks/interview-room/use-thinking-filler';
import { RoomStage } from './room-stage';
import { RoomTopBar } from './room-top-bar';
import { showToast } from './toast-stack';
import { confirmModal } from './confirm-dialog';
import {
  CameraPip,
  RoomFullscreenGate,
  RoomStartGate,
  RoomSystemFailed,
} from './interview-room-overlays';

interface InterviewRoomShellProps {
  sessionId: string;
}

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
  // The server can pause on its own (idle watchdog); filled in below once the
  // handlers it needs exist.
  const serverInterruptRef = useRef<(payload: ServerInterruptPayload) => void>(() => {});
  const roomGateRef = useRef<RoomGate>('idle');
  const [attemptsRemaining, setAttemptsRemaining] = useState(3);
  const [interruptReasons, setInterruptReasons] = useState<string[]>([]);
  const [resumeBusy, setResumeBusy] = useState(false);
  const [needsFullscreen, setNeedsFullscreen] = useState(false);
  const [endingBusy, setEndingBusy] = useState(false);
  const [sessionLoaded, setSessionLoaded] = useState(false);
  const [totalQuestions, setTotalQuestions] = useState<number | null>(null);
  // Clock origin = when the live room first opened in this browser. The
  // session row's started_at is the invite claim time (before consent and
  // device check), so it would show less time than is really left.
  const [startedAtMs, setStartedAtMs] = useState<number | null>(null);
  const sessionStatusRef = useRef<string | null>(null);
  const gateStartedRef = useRef(false);
  const joinedSentRef = useRef(false);

  const { getRecordingElapsedMs, markRecordingStarted, markRecordingPaused } =
    useRecordingTimeline();
  // Proctoring evidence (P3), on the same recording clock as the PiP timeline.
  const { reporter: proctorReporter, reportCaptureFlag, reportMicSignal } =
    useProctorReporter({ sessionId, getRecordingElapsedMs });
  const [screenRequired] = useState(() => isScreenRequiredFor(sessionId));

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
    sendInput,
  } = useInterviewSession({
    sessionId,
    autoStartMic: roomGate === 'active',
    getRecordingElapsedMs,
    onServerInterrupt: (payload) => serverInterruptRef.current(payload),
  });

  useEffect(() => {
    // Authoritative backend status determines initial gate.
    let mounted = true;
    getInterviewSessionCheckpoint(sessionId)
      .then((checkpoint) => {
        if (!mounted) return;
        setSessionLoaded(true);
        setTotalQuestions(checkpoint.total_questions ?? null);
        const status = checkpoint.session.status;
        sessionStatusRef.current = status;
        if (status === 'paused' || status === 'interviewing') {
          setAttemptsRemaining(checkpoint.attempts_remaining);
          if (status === 'paused' && checkpoint.session.last_interrupt_reason === IDLE_REASON) {
            setInterruptReasons([IDLE_REASON]);
          }
          setRoomGate('paused');
        } else if (status === 'forfeited') {
          setInterruptReasons(forfeitReasons(checkpoint.session));
          setRoomGate('forfeited');
        } else if (
          status === 'completed' ||
          status === 'awaiting_media' ||
          status === 'evaluating' ||
          status === 'evaluation_failed'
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
        if (ok) showToast(t('device.switched'), 'success', DEVICE_SWITCHED_TOAST_MS);
        else showToast(t('device.disconnected'), 'error');
      });
    },
    [setAudioInputDevice, t],
  );

  useMicWarnings({ t, roomGate, isClipping, currentQuestionIndex, reportMicSignal });

  const isTTSPlaying = useInterviewSessionStore((s) => s.isTTSPlaying);
  const isProcessing = useInterviewSessionStore((s) => s.isProcessing);
  const isConcluding = useInterviewSessionStore((s) => s.isConcluding);
  const isGreeting = currentQuestion?.topic === 'greeting';
  // Spoken backchannel while the router works (no effect on the TTS lifecycle).
  useThinkingFiller({
    processing: isProcessing && !isConcluding,
    interviewerText: currentQuestion?.questionText,
    enabled: roomGate === 'active' && !isGreeting,
  });

  const { readyEnabled, readySent, handleReady } = useGreetingReady({
    isGreeting,
    greetingQuestionId: currentQuestion?.questionId,
    isTTSPlaying,
    sendReady,
    stopPlayback,
    t,
  });

  const {
    cameraStream,
    screenStream,
    acquireStreams: acquireMedia,
    releaseStreams: releaseMedia,
    startRecording: startMedia,
    stopRecording: stopMedia,
    finalizeManifest,
  } = useInterviewMedia({
    sessionId,
    questionIndex: currentQuestionIndex,
    onError: (msg) => showToast(msg, 'error'),
    screenRequired,
    onCaptureFlag: reportCaptureFlag,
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
    enabled: roomGate === 'active' && !isConcluding,
    screenStream,
    cameraStream,
    onInterrupt: handleInterrupt,
    reporter: proctorReporter,
    onMicSignal: reportMicSignal,
    onStopMedia: () => {
      markRecordingPaused();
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
    enabled: roomGate === 'active' && !isConcluding,
    questionIndex: currentQuestionIndex,
    locale: locale === 'vi' ? 'vi' : 'en',
    reporter: proctorReporter,
    onCaptureFlag: reportCaptureFlag,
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

  // No listening chrome (Finish button included) once the session is
  // concluding: a click there would be a silent no-op (invariant I-2).
  const showListeningChrome =
    roomGate === 'active' &&
    !isGreeting &&
    !isPlaying &&
    !isProcessing &&
    !isConcluding;

  useEffect(() => {
    const key = `interview_clock_start:${sessionId}`;
    try {
      const saved = Number(sessionStorage.getItem(key));
      if (Number.isFinite(saved) && saved > 0) {
        setStartedAtMs(saved);
      } else if (roomGate === 'active') {
        const now = Date.now();
        sessionStorage.setItem(key, String(now));
        setStartedAtMs(now);
      }
    } catch {
      // Storage blocked: the countdown simply stays hidden.
    }
  }, [sessionId, roomGate]);

  // 3 minutes without any input: disconnect. The server pauses the session
  // without spending a violation attempt; the candidate resumes with
  // "Continue" or by reopening the invite link.
  const handleIdle = useCallback(() => {
    markRecordingPaused();
    void stopMedia();
    stopAllAudio();
    setInterruptReasons([IDLE_REASON]);
    setRoomGate((g) => (g === 'active' ? 'paused' : g));
    void interruptInterview({
      sessionId,
      reasons: [IDLE_REASON],
      questionIndex: currentQuestionIndex,
      clientTimestamp: Date.now(),
    }).catch(() => undefined);
  }, [markRecordingPaused, stopMedia, stopAllAudio, sessionId, currentQuestionIndex]);

  useIdleDisconnect({
    enabled: roomGate === 'active' && !isConcluding,
    onIdle: handleIdle,
    onInput: sendInput,
  });

  // Follow a pause the server decided on its own. Without this the room would
  // keep looking live while the session is paused and answers are dropped.
  useEffect(() => {
    roomGateRef.current = roomGate;
  }, [roomGate]);
  useEffect(() => {
    serverInterruptRef.current = (payload) => {
      if (roomGateRef.current !== 'active') return;
      markRecordingPaused();
      void stopMedia();
      handleInterrupt({
        forfeited: payload.forfeited ?? false,
        attemptsRemaining: payload.attemptsRemaining ?? -1,
        reasons: payload.reasons ?? [],
      });
    };
  }, [markRecordingPaused, stopMedia, handleInterrupt]);

  const { handleResume, startRoom, handleEnterFullscreen } = useRoomGateActions({
    sessionId,
    router,
    t,
    roomGate,
    resumeBusy,
    setRoomGate,
    setAttemptsRemaining,
    setNeedsFullscreen,
    setInterruptReasons,
    setResumeBusy,
    sessionStatusRef,
    gateStartedRef,
    joinedSentRef,
    sendJoined,
    unlockAudio,
    resumeIncomingAudio,
    startMedia,
    acquireMedia,
    releaseMedia,
    onCaptureFlag: reportCaptureFlag,
    markRecordingStarted,
    pushRecordingClock,
    resetGuard,
    armFullscreenGrace,
  });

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

  useRoomMediaFinalize({
    sessionId,
    phase,
    roomGate,
    setRoomGate,
    stopMedia,
    stopMic,
    finalizeManifest,
    router,
    t,
  });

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

      <RoomTopBar
        t={t}
        isGreeting={isGreeting}
        questionIndex={currentQuestionIndex}
        totalQuestions={totalQuestions}
        startedAtMs={startedAtMs}
        showMicSelect={roomGate === 'active' && audioInputs.length > 0}
        audioInputs={audioInputs}
        selectedDeviceId={selectedDeviceId}
        onMicChange={handleMicChange}
        showLeaveEarly={
          roomGate === 'active' && !endingBusy && !isConcluding && phase !== 'completed'
        }
        endingBusy={endingBusy}
        onLeaveEarly={() => void handleEndInterview()}
        connectionStatus={connectionStatus}
      />

      <RoomStage
        t={t}
        aiState={aiState}
        audioLevelSource={audioLevelSource}
        question={currentQuestion}
        isGreeting={isGreeting}
        showReadyButton={isGreeting && roomGate === 'active'}
        readyDisabled={!readyEnabled || readySent}
        readySent={readySent}
        onReady={handleReady}
        thinking={isProcessing && !isPlaying}
        listening={showListeningChrome}
        onFinishAnswer={() => void submitCurrentAnswer()}
      />

      {/* Camera PiP */}
      {cameraStream && roomGate === 'active' && (
        <CameraPip stream={cameraStream} />
      )}

      {roomGate === 'idle' && (
        <RoomStartGate loaded={sessionLoaded} onStart={() => void startRoom()} />
      )}

      {/* Fullscreen gate: shown when share/media succeeded but fullscreen did
          not stick. AI has not been signaled yet (awaiting_fullscreen), or
          fullscreen was lost while active. */}
      {(roomGate === 'awaiting_fullscreen' ||
        (roomGate === 'active' && needsFullscreen)) && (
        <RoomFullscreenGate onEnterFullscreen={() => void handleEnterFullscreen()} />
      )}

      {(roomGate === 'paused' || roomGate === 'forfeited') && (
        <InterviewPausedOverlay
          forfeited={roomGate === 'forfeited'}
          attemptsRemaining={attemptsRemaining}
          reasons={interruptReasons}
          onResume={() => void handleResume()}
          onExit={() => router.push('/candidate')}
          busy={resumeBusy}
        />
      )}

      {roomGate === 'active' && <AudioResumePrompt />}

      {roomGate === 'system_failed' && (
        <RoomSystemFailed onExit={() => router.push('/candidate')} />
      )}
    </div>
  );
}
