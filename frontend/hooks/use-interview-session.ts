'use client';

import { useEffect, useCallback, useRef, useMemo } from 'react';
import { useSocket } from './use-socket';
import { useAudioRecorder } from './use-audio-recorder';
import { useTTSPlayer } from './use-tts-player';
import { useFlowControl } from './use-flow-control';
import { useInterviewAnswerSubmit } from './use-interview-answer-submit';
import { useInterviewEndpointing } from './use-interview-endpointing';
import { useInterviewSessionStore } from '@/stores/interview-session-store';
import { emitInterviewSlo } from '@/lib/interview-slo';
import { showToast } from '@/components/toast-stack';
import { useI18n } from '@/lib/i18n';
import type { AudioInputDevice } from '@/lib/audio-devices';
import type { SessionQuestionPayload } from '@/types/ws-events';
import type { SessionQuestion } from '@/types/session';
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
  audioLevel: number;
  isClipping: boolean;
  audioInputs: AudioInputDevice[];
  selectedDeviceId: string | null;
  isPlaying: boolean;
  sendReady: () => void;
  sendJoined: () => void;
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
}: UseInterviewSessionOptions): UseInterviewSessionReturn {
  // V2 is the only implementation; flag documents the modular path and preserves API.
  void INTERVIEW_HOOK_V2;

  const addQuestion = useInterviewSessionStore((s) => s.addQuestion);
  const setPartialTranscript = useInterviewSessionStore((s) => s.setPartialTranscript);
  const completeSession = useInterviewSessionStore((s) => s.completeSession);
  const failSession = useInterviewSessionStore((s) => s.failSession);
  const setConcluding = useInterviewSessionStore((s) => s.setConcluding);

  const { emit: socketEmit, on: socketOn, off: socketOff } = useSocket({
    sessionId,
  });

  const onChunk = useCallback(
    (chunk: Blob) => {
      const state = useInterviewSessionStore.getState();
      if (state.isTTSPlaying || state.isProcessing) return;
      chunk.arrayBuffer().then((buffer) => {
        const latest = useInterviewSessionStore.getState();
        if (latest.isTTSPlaying || latest.isProcessing) return;
        socketEmit('audio:chunk', buffer);
      });
    },
    [socketEmit],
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
    setAudioInputDevice,
    isRecording,
    permissionDenied,
    audioLevel,
    isClipping,
    audioInputs,
    selectedDeviceId,
  } = useAudioRecorder({ onChunk, onDeviceLost });

  const getRecordingElapsedMsRef = useRef(getRecordingElapsedMs);
  getRecordingElapsedMsRef.current = getRecordingElapsedMs;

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

  const { enqueueChunk, isPlaying, unlockAudio, stopPlayback, suspendPlayback, resumePlayback } =
    useTTSPlayer({ onFirstAudible: reportTtsPlayhead });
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
      resumeSending();
    }, 1000);
    return () => window.clearTimeout(resumeTimer);
  }, [isTTSPlaying, isProcessing, pauseSending, resumeSending, autoStartMic]);

  /** Drop TTS while proctor-paused so leftover gateway chunks cannot keep talking. */
  const suppressTtsRef = useRef(false);
  /**
   * Proctor / fullscreen-exit pause latch. Distinct from Ready barge-in:
   * while true, session:question must NOT resumePlayback (that invert caused
   * "exit fullscreen → AI keeps talking").
   */
  const proctorPausedRef = useRef(false);
  const isConcludingRef = useRef(false);
  const wasTtsPlayingRef = useRef(false);
  /** Ignore STT until this timestamp (post-TTS echo guard). */
  const echoGuardUntilRef = useRef(0);
  /** Speech-clock start for answer_duration_ms. */
  const listenStartedAtRef = useRef<number | null>(null);

  /** Cross-hook wiring: answer-submit ↔ endpointing circular callbacks. */
  const armListenTimersBridgeRef = useRef<() => void>(() => {});
  const clearListenTimersBridgeRef = useRef<() => void>(() => {});

  const {
    submitAnswerFromTranscript,
    emitNoAnswer,
    endProcessing,
    clearProcessingSafetyTimer,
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

  // When TTS starts: clear timers. When TTS stops and not processing: re-arm listen.
  // Emit tts:playback_finished on every TTS stop so gateway rotates the listening
  // stream onto the *main* question (soft-turn encourage/clarify/redirect/followup/confirm IDs
  // must not become assembly keys). Also finalizes concluding handshake.
  useEffect(() => {
    if (wasTtsPlayingRef.current && !isTTSPlaying) {
      echoGuardUntilRef.current = Date.now() + 1000;
      const mainId = answerRefs.mainQuestionRef.current?.questionId;
      const currentId =
        useInterviewSessionStore.getState().currentQuestion?.questionId ?? '';
      const qid = mainId || currentId;
      socketEmit('tts:playback_finished', {
        sessionId,
        questionId: qid || undefined,
      });
    }
    wasTtsPlayingRef.current = isTTSPlaying;
    if (isTTSPlaying) {
      clearListenTimers();
      endProcessing();
      return;
    }
    if (
      answerRefs.isProcessingRef.current ||
      useInterviewSessionStore.getState().isProcessing
    ) {
      return;
    }
    const question = useInterviewSessionStore.getState().currentQuestion;
    if (!question || question.topic === 'greeting') {
      return;
    }
    if (
      answerRefs.hasSubstantiveSpeechRef.current &&
      isSubstantiveAnswer(answerRefs.answerBufferRef.current)
    ) {
      armPostFinalGrace();
      return;
    }
    armListenTimers();
  }, [
    isTTSPlaying,
    clearListenTimers,
    armListenTimers,
    armPostFinalGrace,
    endProcessing,
    socketEmit,
    sessionId,
    answerRefs,
  ]);

  const sendReady = useCallback(() => {
    socketEmit('session:ready', { sessionId });
  }, [socketEmit, sessionId]);

  const sendJoined = useCallback(() => {
    socketEmit('session:joined', { sessionId });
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

  const autoStartedRef = useRef(false);
  useEffect(() => {
    if (autoStartMic && !autoStartedRef.current) {
      autoStartedRef.current = true;
      void startRecording().then(() => {
        const state = useInterviewSessionStore.getState();
        if (state.isTTSPlaying || state.isProcessing) {
          pauseSending();
        }
      });
    }
    if (!autoStartMic) {
      autoStartedRef.current = false;
    }
  }, [autoStartMic, startRecording, pauseSending]);

  useEffect(() => {
    const {
      submittedTurnIdsRef,
      noAnswerSentForTurnRef,
      isProcessingRef,
      answerBufferRef,
      latestPartialRef,
      hasSubstantiveSpeechRef,
      mainQuestionRef,
      lastFinalAtRef,
      lastAnswerSubmissionRef,
      processingRetryUsedRef,
      silentEncouragedMainTurnRef,
      postStartedAtRef,
      postQuestionIdRef,
      firstTtsLoggedForPostRef,
      armProcessingSafetyRef,
    } = answerRefs;

    const handleQuestion = (payload: unknown) => {
      const data = payload as SessionQuestionPayload;
      const next: SessionQuestion = {
        questionId: data.questionId,
        questionText: data.questionText,
        receivedAt: Date.now(),
        topic: data.topic,
      };
      addQuestion(next);

      // A closing turn is a goodbye, not a question. Never open a listening
      // window or advance the counter for it — mirror the concluding handshake
      // so a replayed/late closing does not strand the candidate in
      // "Question N / Answer out loud".
      if (data.topic === 'closing') {
        isConcludingRef.current = true;
        setConcluding(true);
        proctorPausedRef.current = true;
        suppressTtsRef.current = false;
        noAnswerSentForTurnRef.current = null;
        lastFinalAtRef.current = null;
        listenStartedAtRef.current = null;
        resetAnswerBuffers();
        setPartialTranscript('');
        clearListenTimers();
        clearPendingCommit();
        stopRecording();
        endProcessing();
        stopPlayback();
        resumePlayback();
        return;
      }

      const soft =
        data.topic === 'greeting' ||
        data.topic === 'encourage' ||
        data.topic === 'clarify' ||
        data.topic === 'redirect' ||
        data.topic === 'follow_up' ||
        data.topic === 'confirm' ||
        data.topic === 'acknowledge';
      if (!soft) {
        mainQuestionRef.current = next;
        silentEncouragedMainTurnRef.current.clear();
      } else if (data.topic === 'redirect') {
        emitInterviewSlo({
          metric: 'redirect_soft_turn',
          sessionId,
          topic: 'redirect',
          at: Date.now(),
        });
      }
      noAnswerSentForTurnRef.current = null;
      submittedTurnIdsRef.current.delete(next.questionId);
      lastFinalAtRef.current = null;
      lastAnswerSubmissionRef.current = null;
      processingRetryUsedRef.current = null;
      listenStartedAtRef.current = null;
      resetAnswerBuffers();
      setPartialTranscript('');
      endProcessing();
      clearListenTimers();
      clearPendingCommit();

      // Proctor pause wins: never re-arm TTS/mic from late soft-turns after Esc.
      if (proctorPausedRef.current) {
        suppressTtsRef.current = true;
        suspendPlayback();
        return;
      }

      // New turn: barge-in over any residual audio from the previous turn, then
      // allow the incoming chunks for this question to play.
      stopPlayback();
      suppressTtsRef.current = false;
      resumePlayback();

      if (
        !useInterviewSessionStore.getState().isTTSPlaying &&
        next.topic !== 'greeting'
      ) {
        armListenTimers();
      }
    };

    const handleSessionInterrupted = () => {
      proctorPausedRef.current = true;
      suppressTtsRef.current = true;
      clearListenTimers();
      endProcessing();
      suspendPlayback();
    };

    const handleSessionResumed = () => {
      isConcludingRef.current = false;
      proctorPausedRef.current = false;
      suppressTtsRef.current = false;
      resumePlayback();
    };

    const handleSessionConcluding = (_payload: unknown) => {
      isConcludingRef.current = true;
      setConcluding(true);
      proctorPausedRef.current = true;
      suppressTtsRef.current = false;
      clearListenTimers();
      clearPendingCommit();
      stopRecording();
      endProcessing();
      resumePlayback();
    };

    const handleSessionTerminated = (payload: unknown) => {
      isConcludingRef.current = false;
      setConcluding(false);
      clearListenTimers();
      clearPendingCommit();
      endProcessing();
      const reason =
        payload &&
        typeof payload === 'object' &&
        'reason' in payload &&
        typeof (payload as { reason: unknown }).reason === 'string'
          ? (payload as { reason: string }).reason
          : 'system';
      // Closing handshake / timeout after a real interview → success path.
      // Infrastructure abort (AI down, workflow error) → failed, not complete.
      if (reason === 'handshake' || reason === 'timeout') {
        completeSession();
        return;
      }
      failSession('system');
    };

    const handlePartialTranscript = (payload: unknown) => {
      if (isProcessingRef.current) return;
      const state = useInterviewSessionStore.getState();
      if (state.isTTSPlaying || state.isProcessing) return;
      if (Date.now() < echoGuardUntilRef.current) return;

      const data = payload as { text: string };
      const text = (data.text || '').trim();
      if (!text || isJunkTranscript(text)) {
        if (text) {
          emitInterviewSlo({
            metric: 'junk_filtered',
            sessionId,
            textPreview: text.slice(0, 80),
            at: Date.now(),
          });
        }
        // Ignore junk — do not cancel a pending post-final grace commit.
        return;
      }
      if (listenStartedAtRef.current == null) {
        listenStartedAtRef.current = Date.now();
      }
      latestPartialRef.current = text;
      syncDraftTranscript();
      const draft = buildCommitText(answerBufferRef.current, text);
      if (isSubstantiveAnswer(text) || isSubstantiveAnswer(draft)) {
        hasSubstantiveSpeechRef.current = true;
        clearPendingCommit();
        // New speech during grace → cancel commit, keep listening.
        armSilenceTimer();
      }
    };

    const handleFinalTranscript = (payload: unknown) => {
      if (isProcessingRef.current) {
        console.info('[interview] transcript:final ignored (processing)', {
          length: String((payload as { text?: string })?.text ?? '').length,
        });
        return;
      }
      const state = useInterviewSessionStore.getState();
      if (state.isTTSPlaying || state.isProcessing) {
        console.info('[interview] transcript:final ignored (tts/processing gate)', {
          isTTSPlaying: state.isTTSPlaying,
          isProcessing: state.isProcessing,
          length: String((payload as { text?: string })?.text ?? '').length,
        });
        return;
      }
      if (Date.now() < echoGuardUntilRef.current) {
        console.info('[interview] transcript:final ignored (echo guard)', {
          length: String((payload as { text?: string })?.text ?? '').length,
        });
        return;
      }

      const data = payload as { text: string };
      const text = (data.text || '').trim();
      if (!text || isJunkTranscript(text)) {
        if (text) {
          emitInterviewSlo({
            metric: 'junk_filtered',
            sessionId,
            textPreview: text.slice(0, 80),
            at: Date.now(),
          });
        }
        return;
      }
      if (listenStartedAtRef.current == null) {
        listenStartedAtRef.current = Date.now();
      }

      latestPartialRef.current = '';
      if (isSubstantiveAnswer(text)) {
        clearPendingCommit();
        answerBufferRef.current = mergeAnswerSegments(answerBufferRef.current, text);
        hasSubstantiveSpeechRef.current = true;
        lastFinalAtRef.current = Date.now();
        syncDraftTranscript();
        // Server already waited trailing_silence. Only arm short client grace.
        armPostFinalGrace();
        return;
      }
      // Non-substantive final: keep listening; do not commit.
      syncDraftTranscript();
    };

    const handleAudioResponse = (payload: unknown) => {
      if (suppressTtsRef.current) {
        return;
      }
      const postAt = postStartedAtRef.current;
      if (postAt != null && !firstTtsLoggedForPostRef.current) {
        firstTtsLoggedForPostRef.current = true;
        emitInterviewSlo({
          metric: 'post_to_first_tts',
          sessionId,
          questionId: postQuestionIdRef.current,
          ms: Math.max(0, Date.now() - postAt),
          targetMaxMs: 3_500,
          at: Date.now(),
        });
      }
      endProcessing();
      enqueueChunk(payload as ArrayBuffer);
    };

    const handleSessionComplete = () => {
      clearListenTimers();
      endProcessing();
      completeSession();
    };

    // Positive heartbeat from the gateway: the answer reached the workflow and
    // the next turn is being generated. Grant a fresh safety window so we do
    // not prematurely retry/unlock while the LLM is genuinely working.
    const handleSessionProcessing = () => {
      if (isProcessingRef.current) {
        armProcessingSafetyRef.current();
      }
    };

    socketOn('session:question', handleQuestion);
    socketOn('session:interrupted', handleSessionInterrupted);
    socketOn('session:resumed', handleSessionResumed);
    socketOn('session:concluding', handleSessionConcluding);
    socketOn('session:terminated', handleSessionTerminated);
    socketOn('session:processing', handleSessionProcessing);
    socketOn('transcript:partial', handlePartialTranscript);
    socketOn('transcript:final', handleFinalTranscript);
    socketOn('audio:response', handleAudioResponse);
    socketOn('session:complete', handleSessionComplete);

    return () => {
      socketOff('session:question', handleQuestion);
      socketOff('session:interrupted', handleSessionInterrupted);
      socketOff('session:resumed', handleSessionResumed);
      socketOff('session:concluding', handleSessionConcluding);
      socketOff('session:terminated', handleSessionTerminated);
      socketOff('session:processing', handleSessionProcessing);
      socketOff('transcript:partial', handlePartialTranscript);
      socketOff('transcript:final', handleFinalTranscript);
      socketOff('audio:response', handleAudioResponse);
      socketOff('session:complete', handleSessionComplete);
      // Do NOT clearListenTimers here — this effect rebinds when handler
      // identities change; wiping Dual-Timer mid-grace caused the AI freeze
      // after transcript:final (no POST / RouteNextTurn).
      clearProcessingSafetyTimer();
      clearPendingCommit();
    };
  }, [
    socketOn,
    socketOff,
    sessionId,
    addQuestion,
    setPartialTranscript,
    enqueueChunk,
    stopPlayback,
    suspendPlayback,
    resumePlayback,
    completeSession,
    failSession,
    setConcluding,
    stopRecording,
    clearProcessingSafetyTimer,
    armListenTimers,
    armSilenceTimer,
    armPostFinalGrace,
    endProcessing,
    resetAnswerBuffers,
    syncDraftTranscript,
    clearPendingCommit,
    clearListenTimers,
    answerRefs,
  ]);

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
  }, [clearListenTimers, suspendPlayback]);

  const resumeIncomingAudio = useCallback(() => {
    proctorPausedRef.current = false;
    suppressTtsRef.current = false;
    resumePlayback();
  }, [resumePlayback]);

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
    audioLevel,
    isClipping,
    audioInputs,
    selectedDeviceId,
    isPlaying,
    sendReady,
    sendJoined,
    unlockAudio,
  };
}
