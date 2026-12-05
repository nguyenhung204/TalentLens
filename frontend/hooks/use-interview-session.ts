'use client';

import { useEffect, useCallback, useRef, useMemo, useState } from 'react';
import { useSocket } from './use-socket';
import { useAudioRecorder } from './use-audio-recorder';
import { useTTSPlayer } from './use-tts-player';
import { useFlowControl } from './use-flow-control';
import { useInterviewAnswerSubmit } from './use-interview-answer-submit';
import type { AnswerStartMark } from './interview-answer/types';
import { useInterviewEndpointing } from './use-interview-endpointing';
import { useInterviewSessionStore } from '@/stores/interview-session-store';
import { AudioUplink } from '@/lib/interview/audio-uplink';
import type {
  UseInterviewSessionOptions,
  UseInterviewSessionReturn,
} from './interview-session/session-types';
import { useDeviceLostToast } from './interview-session/use-device-lost-toast';
import { usePersistedQuestion } from './interview-session/use-persisted-question';
import { useSessionControlRefs } from './interview-session/use-session-control-refs';
import { useAnswerRecovery } from './interview-session/use-answer-recovery';
import { useTtsTurnBoundary } from './interview-session/use-tts-turn-boundary';
import { useSessionSignals } from './interview-session/use-session-signals';
import { useSessionSocketEvents } from './interview-session/use-session-socket-events';
import { useFinishAnswer } from './interview-session/use-finish-answer';
import { useRoomActivation } from './interview-session/use-room-activation';
import { useRoomMicGate } from './interview-session/use-room-mic-gate';
import {
  NO_SPEECH_SILENCE_MS,
  END_TURN_SILENCE_MS,
  POST_FINAL_GRACE_MS,
  SHORT_POST_FINAL_GRACE_MS,
  OPEN_ENDED_POST_FINAL_GRACE_MS,
  MAX_TURN_LISTEN_MS,
  PROCESSING_SAFETY_MS,
} from '@/lib/interview/timing';
import {
  isJunkTranscript,
  isSubstantiveAnswer,
  mergeAnswerSegments,
  buildCommitText,
} from '@/lib/interview/transcript';

/**
 * Phase 4d modular interview hooks. Default on.
 * Set NEXT_PUBLIC_INTERVIEW_HOOK_V2=false is a no-op — V2 is the only path;
 * the public return API shape matches the pre-split hook so callers do not break.
 */
export const INTERVIEW_HOOK_V2 =
  process.env.NEXT_PUBLIC_INTERVIEW_HOOK_V2 !== 'false';

// Re-export so existing imports (components, tests) keep working while the
// implementations live in single-responsibility modules.
export {
  NO_SPEECH_SILENCE_MS,
  END_TURN_SILENCE_MS,
  POST_FINAL_GRACE_MS,
  SHORT_POST_FINAL_GRACE_MS,
  OPEN_ENDED_POST_FINAL_GRACE_MS,
  MAX_TURN_LISTEN_MS,
  PROCESSING_SAFETY_MS,
  isJunkTranscript,
  isSubstantiveAnswer,
  mergeAnswerSegments,
  buildCommitText,
};

/** @deprecated Prefer NO_SPEECH_SILENCE_MS — kept for older imports. */
export const SILENCE_TIMEOUT_MS = NO_SPEECH_SILENCE_MS;

/**
 * Thin orchestrator: media (mic + TTS) + endpointing + answer submit + sockets.
 * Silence-gated commit: accumulate STT finals, POST only after end-turn silence.
 */
export function useInterviewSession({
  sessionId,
  autoStartMic = false,
  getRecordingElapsedMs,
  onServerInterrupt,
}: UseInterviewSessionOptions): UseInterviewSessionReturn {
  // V2 is the only implementation; flag documents the modular path and preserves API.
  void INTERVIEW_HOOK_V2;

  const addQuestion = useInterviewSessionStore((s) => s.addQuestion);
  const setPartialTranscript = useInterviewSessionStore((s) => s.setPartialTranscript);
  const completeSession = useInterviewSessionStore((s) => s.completeSession);
  const failSession = useInterviewSessionStore((s) => s.failSession);
  const setConcluding = useInterviewSessionStore((s) => s.setConcluding);

  // Reconnect-safe mic uplink. The socket and recorder are created by sibling
  // hooks, so they are late-bound with uplink.configure() below.
  const [uplink] = useState(
    () =>
      new AudioUplink({
        canForward: () => {
          const state = useInterviewSessionStore.getState();
          return !state.isTTSPlaying && !state.isProcessing;
        },
      }),
  );
  /** Late-bound hooks fed by hooks created after the socket. */
  const cancelFinishBridgeRef = useRef<(opts?: { recoverable?: boolean }) => void>(
    () => {},
  );
  const resumeReadyBridgeRef = useRef<() => void>(() => {});
  const handleSocketJoined = useCallback(() => {
    uplink.onJoined();
    // A reconnect while a resume_ready is still unacked sends it again.
    resumeReadyBridgeRef.current();
  }, [uplink]);
  const handleSocketDisconnected = useCallback(() => {
    uplink.onDisconnected();
    // The click is only parked: it comes back with a notice + silence clock.
    cancelFinishBridgeRef.current({ recoverable: true });
  }, [uplink]);

  const {
    emit: socketEmit,
    emitAudio: socketEmitAudio,
    emitWithAck: socketEmitWithAck,
    on: socketOn,
    off: socketOff,
  } = useSocket({
    sessionId,
    onJoined: handleSocketJoined,
    onDisconnected: handleSocketDisconnected,
  });

  useEffect(() => {
    uplink.configure({ send: socketEmitAudio });
  }, [uplink, socketEmitAudio]);

  usePersistedQuestion(sessionId, addQuestion);

  /** Serialises Blob→ArrayBuffer reads so chunks always leave in order. */
  const chunkChainRef = useRef<Promise<void>>(Promise.resolve());
  const onChunk = useCallback(
    (chunk: Blob) => {
      const state = useInterviewSessionStore.getState();
      if (state.isTTSPlaying || state.isProcessing) return;
      // Segment identity is captured synchronously, before any reconnect can
      // restart the recorder underneath this chunk.
      const epoch = uplink.epoch;
      chunkChainRef.current = chunkChainRef.current
        .then(() => chunk.arrayBuffer())
        .then((buffer) => {
          const latest = useInterviewSessionStore.getState();
          if (latest.isTTSPlaying || latest.isProcessing) return;
          uplink.push(buffer, epoch);
        })
        .catch(() => undefined);
    },
    [uplink],
  );

  const onDeviceLost = useDeviceLostToast();

  const {
    startRecording,
    stopRecording,
    pauseSending,
    resumeSending,
    restartSegment,
    setAudioInputDevice,
    isRecording,
    permissionDenied,
    audioLevelSource,
    isClipping,
    audioInputs,
    selectedDeviceId,
  } = useAudioRecorder({ onChunk, onDeviceLost });

  useEffect(() => {
    uplink.configure({ restartSegment });
  }, [uplink, restartSegment]);

  const getRecordingElapsedMsRef = useRef(getRecordingElapsedMs);

  useEffect(() => {
    getRecordingElapsedMsRef.current = getRecordingElapsedMs;
  }, [getRecordingElapsedMs]);

  const reportTtsPlayhead = useCallback(
    (info: { delayMs: number }) => {
      const questionId =
        useInterviewSessionStore.getState().currentQuestion?.questionId ?? '';
      if (!questionId) return;
      const base = getRecordingElapsedMsRef.current?.() ?? null;
      if (base == null || !Number.isFinite(base)) return;
      const elapsedMs = Math.max(0, Math.floor(base + info.delayMs));
      socketEmit('media:tts_playhead', {
        sessionId,
        questionId,
        elapsedMs,
      });
    },
    [socketEmit, sessionId],
  );

  // Recording-clock ms when the mic first opens for a turn: the answer WAV
  // starts here, so rich-media chapters / echo exclusion anchor on it.
  const answerStartRef = useRef<AnswerStartMark | null>(null);
  const markAnswerStart = useCallback(() => {
    const turnId = useInterviewSessionStore.getState().currentQuestion?.turnId;
    if (!turnId || answerStartRef.current?.turnId === turnId) return;
    const elapsed = getRecordingElapsedMsRef.current?.() ?? null;
    if (elapsed == null || !Number.isFinite(elapsed)) return;
    answerStartRef.current = { turnId, elapsedMs: Math.floor(elapsed) };
  }, []);

  const {
    enqueueChunk,
    beginStream,
    markStreamEnded,
    isPlaying,
    unlockAudio,
    stopPlayback,
    suspendPlayback,
    resumePlayback,
  } = useTTSPlayer({ onFirstAudible: reportTtsPlayhead });
  const isTTSPlaying = useInterviewSessionStore((s) => s.isTTSPlaying);
  const isProcessing = useInterviewSessionStore((s) => s.isProcessing);

  const control = useSessionControlRefs();
  const {
    proctorPausedRef,
    suppressTtsRef,
    listenStartedAtRef,
    roomActiveRef,
    finishRef,
    pausedSinceActiveRef,
  } = control;

  /** Cross-hook wiring: answer-submit ↔ endpointing circular callbacks. */
  const armListenTimersBridgeRef = useRef<() => void>(() => {});
  const clearListenTimersBridgeRef = useRef<() => void>(() => {});

  const {
    submitAnswerDetailed,
    reopenCurrentTurn,
    submitVoiceIntent,
    emitNoAnswer,
    beginProcessing,
    endProcessing,
    failProcessing,
    clearProcessingSafetyTimer,
    restorePersistedSubmission,
    clearPersistedSubmission,
    clearLastAnswerSubmission,
    resetAnswerBuffers,
    syncDraftTranscript,
    refs: answerRefs,
  } = useInterviewAnswerSubmit({
    sessionId,
    socketEmit,
    pauseSending,
    armListenTimersRef: armListenTimersBridgeRef,
    clearListenTimersRef: clearListenTimersBridgeRef,
    proctorPausedRef,
    roomActiveRef,
    listenStartedAtRef,
    answerStartRef,
  });

  const {
    armSilenceTimer,
    armPostFinalGrace,
    armListenTimers,
    clearListenTimers,
    clearPendingCommit,
  } = useInterviewEndpointing({
    emitNoAnswer,
    isProcessingRef: answerRefs.isProcessingRef,
    answerBufferRef: answerRefs.answerBufferRef,
    latestPartialRef: answerRefs.latestPartialRef,
    hasSubstantiveSpeechRef: answerRefs.hasSubstantiveSpeechRef,
    submittedTurnIdsRef: answerRefs.submittedTurnIdsRef,
    noAnswerSentForTurnRef: answerRefs.noAnswerSentForTurnRef,
    proctorPausedRef,
    roomActiveRef,
    finishRef,
    endpointingPathRef: answerRefs.endpointingPathRef,
  });

  useEffect(() => {
    armListenTimersBridgeRef.current = armListenTimers;
    clearListenTimersBridgeRef.current = clearListenTimers;
  }, [armListenTimers, clearListenTimers]);

  useAnswerRecovery({
    sessionId,
    answerRefs,
    socketOn,
    socketOff,
    beginProcessing,
    clearPersistedSubmission,
    clearLastAnswerSubmission,
    failProcessing,
    restorePersistedSubmission,
  });

  useTtsTurnBoundary({
    sessionId,
    isTTSPlaying,
    socketEmit,
    answerRefs,
    control,
    clearListenTimers,
    armListenTimers,
    armPostFinalGrace,
    endProcessing,
  });

  const { sendReady, sendJoined } = useSessionSignals({
    sessionId,
    autoStartMic,
    socketEmitWithAck,
    socketOn,
    socketOff,
  });

  const sendInput = useCallback(() => {
    socketEmit('session:input', { sessionId });
  }, [socketEmit, sessionId]);

  const { submitCurrentAnswer, cancelFinish, notifyFinishFinal } =
    useFinishAnswer({
      sessionId,
      socketEmitWithAck,
      answerRefs,
      control,
      submitAnswerDetailed,
      reopenCurrentTurn,
      clearListenTimers,
      clearPendingCommit,
      armListenTimers,
    });
  useEffect(() => {
    cancelFinishBridgeRef.current = cancelFinish;
  }, [cancelFinish]);

  const { onSocketJoined } = useRoomActivation({
    sessionId,
    autoStartMic,
    socketEmitWithAck,
    answerRefs,
    control,
    reopenCurrentTurn,
    resumePlayback,
    cancelFinish,
    clearListenTimers,
  });
  useEffect(() => {
    resumeReadyBridgeRef.current = onSocketJoined;
  }, [onSocketJoined]);

  const onDataLossNotification = useCallback((message: string) => {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent('interview:toast', { detail: { message, type: 'warning' } }),
      );
    }
  }, []);

  const flowSocket = useMemo(
    () => ({ on: socketOn, off: socketOff }),
    [socketOn, socketOff],
  );
  useFlowControl({ socket: flowSocket, onDataLossNotification });

  useRoomMicGate({
    autoStartMic,
    isTTSPlaying,
    isProcessing,
    startRecording,
    pauseSending,
    resumeSending,
    markAnswerStart,
  });

  useSessionSocketEvents({
    socketOn,
    socketOff,
    clearProcessingSafetyTimer,
    sessionId,
    socketEmit,
    stopRecording,
    answerRefs,
    control,
    addQuestion,
    setPartialTranscript,
    completeSession,
    failSession,
    setConcluding,
    enqueueChunk,
    beginStream,
    markStreamEnded,
    stopPlayback,
    suspendPlayback,
    resumePlayback,
    clearPersistedSubmission,
    endProcessing,
    failProcessing,
    resetAnswerBuffers,
    syncDraftTranscript,
    submitVoiceIntent,
    armListenTimers,
    armSilenceTimer,
    armPostFinalGrace,
    clearListenTimers,
    clearPendingCommit,
    cancelFinish,
    notifyFinishFinal,
    reopenCurrentTurn,
    onServerInterrupt,
  });

  // Session teardown only — never clear Dual-Timer on socket rebind.
  useEffect(() => {
    return () => {
      clearListenTimers();
      clearProcessingSafetyTimer();
      clearPendingCommit();
    };
  }, [clearListenTimers, clearProcessingSafetyTimer, clearPendingCommit]);

  const pauseIncomingAudio = useCallback(() => {
    proctorPausedRef.current = true;
    suppressTtsRef.current = true;
    clearListenTimers();
    suspendPlayback();
  }, [clearListenTimers, suspendPlayback, proctorPausedRef, suppressTtsRef]);

  // Intentionally does NOT lower proctorPausedRef: only the room activation
  // effect does, so a server resume behind a closed gate cannot reopen audio.
  const resumeIncomingAudio = useCallback(() => {
    pausedSinceActiveRef.current = true;
  }, [pausedSinceActiveRef]);

  const syncRecordingClock = useCallback(
    (elapsedMs: number) => {
      socketEmit('media:recording_clock', {
        sessionId,
        elapsedMs: Math.max(0, Math.floor(elapsedMs)),
      });
    },
    [socketEmit, sessionId],
  );

  return {
    startRecording,
    stopRecording,
    stopPlayback,
    pauseIncomingAudio,
    resumeIncomingAudio,
    setAudioInputDevice,
    syncRecordingClock,
    isRecording,
    permissionDenied,
    audioLevelSource,
    isClipping,
    audioInputs,
    selectedDeviceId,
    isPlaying,
    sendReady,
    sendJoined,
    sendInput,
    submitCurrentAnswer,
    unlockAudio,
  };
}
