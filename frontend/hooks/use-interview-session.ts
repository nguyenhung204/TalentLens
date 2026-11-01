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
import { showToast } from '@/components/toast-stack';
import { useI18n } from '@/lib/i18n';
import type { AudioInputDevice } from '@/lib/audio-devices';
import type { AudioLevelSource } from '@/lib/audio/audio-level-store';
import { AudioUplink } from '@/lib/interview/audio-uplink';
import { readPersistedQuestion } from '@/lib/interview/session-question-storage';
import { useSessionControlRefs } from './interview-session/use-session-control-refs';
import { useAnswerRecovery } from './interview-session/use-answer-recovery';
import {
  POST_TTS_ECHO_GUARD_MS,
  useTtsTurnBoundary,
} from './interview-session/use-tts-turn-boundary';
import { useSessionSignals } from './interview-session/use-session-signals';
import {
  useSessionSocketEvents,
  type ServerInterruptPayload,
} from './interview-session/use-session-socket-events';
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

interface UseInterviewSessionOptions {
  sessionId: string;
  autoStartMic?: boolean;
  /** Recording timeline SoT from the room (excludes proctor pauses). */
  getRecordingElapsedMs?: () => number | null;
  /** The server paused the session (e.g. idle watchdog); the room must follow. */
  onServerInterrupt?: (payload: ServerInterruptPayload) => void;
}

interface UseInterviewSessionReturn {
  startRecording: () => Promise<void>;
  stopRecording: () => void;
  stopPlayback: () => void;
  pauseIncomingAudio: () => void;
  resumeIncomingAudio: () => void;
  setAudioInputDevice: (deviceId: string) => Promise<boolean>;
  isRecording: boolean;
  permissionDenied: boolean;
  /** Live mic level store — subscribe with useAudioLevel where it is drawn. */
  audioLevelSource: AudioLevelSource;
  isClipping: boolean;
  audioInputs: AudioInputDevice[];
  selectedDeviceId: string | null;
  isPlaying: boolean;
  sendReady: () => Promise<void>;
  sendJoined: () => Promise<void>;
  /** Tell the server a person is here (mouse/keyboard), throttled by the caller. */
  sendInput: () => void;
  submitCurrentAnswer: () => Promise<boolean>;
  unlockAudio: () => void;
  syncRecordingClock: (elapsedMs: number) => void;
}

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
  const handleSocketJoined = useCallback(() => uplink.onJoined(), [uplink]);
  const handleSocketDisconnected = useCallback(
    () => uplink.onDisconnected(),
    [uplink],
  );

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

  // An acknowledged question must survive a same-tab refresh. Without this,
  // Redis would correctly consider it delivered while the freshly loaded UI no
  // longer knows which turn it is showing.
  useEffect(() => {
    const persisted = readPersistedQuestion(sessionId);
    if (!persisted) return;
    const state = useInterviewSessionStore.getState();
    if (!state.questions.some((question) => question.turnId === persisted.turnId)) {
      addQuestion(persisted);
    }
  }, [addQuestion, sessionId]);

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

  const { t } = useI18n();
  const onDeviceLost = useCallback(
    (fallbackDeviceId: string | null) => {
      if (fallbackDeviceId) {
        showToast(t('device.disconnectedSwitched'), 'warning');
      } else {
        showToast(t('device.disconnected'), 'error');
      }
    },
    [t],
  );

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

  useEffect(() => {
    if (isTTSPlaying || isProcessing) {
      pauseSending();
      return;
    }
    if (!autoStartMic) {
      return;
    }
    // Post-TTS echo guard: keep mic paused until room bleed settles.
    // Do NOT start answer_duration clock here — silence after TTS would
    // inflate meaty/clarify. Clock starts on first substantive speech.
    const resumeTimer = window.setTimeout(() => {
      markAnswerStart();
      resumeSending();
    }, POST_TTS_ECHO_GUARD_MS);
    return () => window.clearTimeout(resumeTimer);
  }, [
    isTTSPlaying,
    isProcessing,
    pauseSending,
    resumeSending,
    autoStartMic,
    markAnswerStart,
  ]);

  const control = useSessionControlRefs();
  const { proctorPausedRef, suppressTtsRef, listenStartedAtRef } = control;

  /** Cross-hook wiring: answer-submit ↔ endpointing circular callbacks. */
  const armListenTimersBridgeRef = useRef<() => void>(() => {});
  const clearListenTimersBridgeRef = useRef<() => void>(() => {});

  const {
    submitAnswerFromTranscript,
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
    submitAnswerFromTranscript,
    emitNoAnswer,
    isProcessingRef: answerRefs.isProcessingRef,
    answerBufferRef: answerRefs.answerBufferRef,
    latestPartialRef: answerRefs.latestPartialRef,
    hasSubstantiveSpeechRef: answerRefs.hasSubstantiveSpeechRef,
    submittedTurnIdsRef: answerRefs.submittedTurnIdsRef,
    noAnswerSentForTurnRef: answerRefs.noAnswerSentForTurnRef,
    proctorPausedRef,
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

  // Sole owner of mic start for the active room. startRecording is idempotent,
  // so re-running this effect (StrictMode remount, dep identity change) never
  // opens a second capture.
  const autoStartedRef = useRef(false);
  useEffect(() => {
    if (!autoStartMic || autoStartedRef.current) return;
    autoStartedRef.current = true;
    void startRecording().then(() => {
      const state = useInterviewSessionStore.getState();
      if (state.isTTSPlaying || state.isProcessing) {
        pauseSending();
      }
    });
    return () => {
      // StrictMode's simulated unmount runs the recorder's stopRecording
      // cleanup; without this reset the remount would never restart the mic.
      autoStartedRef.current = false;
    };
  }, [autoStartMic, startRecording, pauseSending]);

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

  const resumeIncomingAudio = useCallback(() => {
    proctorPausedRef.current = false;
    suppressTtsRef.current = false;
    resumePlayback();
  }, [resumePlayback, proctorPausedRef, suppressTtsRef]);

  const syncRecordingClock = useCallback(
    (elapsedMs: number) => {
      socketEmit('media:recording_clock', {
        sessionId,
        elapsedMs: Math.max(0, Math.floor(elapsedMs)),
      });
    },
    [socketEmit, sessionId],
  );

  const submitCurrentAnswer = useCallback(async (): Promise<boolean> => {
    if (proctorPausedRef.current) return false;
    const state = useInterviewSessionStore.getState();
    if (state.isTTSPlaying || state.isProcessing) return false;
    const { answerBufferRef, latestPartialRef, endpointingPathRef } = answerRefs;
    const text = buildCommitText(
      answerBufferRef.current,
      latestPartialRef.current || state.partialTranscript,
    );
    if (!isSubstantiveAnswer(text)) return false;
    clearListenTimers();
    clearPendingCommit();
    endpointingPathRef.current = 'manual';
    return submitAnswerFromTranscript(text);
  }, [
    answerRefs,
    clearListenTimers,
    clearPendingCommit,
    submitAnswerFromTranscript,
    proctorPausedRef,
  ]);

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
