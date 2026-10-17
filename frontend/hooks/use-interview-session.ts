'use client';

import { useEffect, useCallback, useRef, useMemo, useState } from 'react';
import { useSocket } from './use-socket';
import { useAudioRecorder } from './use-audio-recorder';
import { useTTSPlayer } from './use-tts-player';
import { useFlowControl } from './use-flow-control';
import { useInterviewAnswerSubmit } from './use-interview-answer-submit';
import { useInterviewEndpointing } from './use-interview-endpointing';
import { useInterviewSessionStore } from '@/stores/interview-session-store';
import { getAnswerSubmissionRecovery } from '@/features/interviews/api';
import { emitInterviewSlo } from '@/lib/interview-slo';
import { showToast } from '@/components/toast-stack';
import { useI18n } from '@/lib/i18n';
import type { AudioInputDevice } from '@/lib/audio-devices';
import type { AudioLevelSource } from '@/lib/audio/audio-level-store';
import { AudioUplink } from '@/lib/interview/audio-uplink';
import type {
  SessionQuestionPayload,
  SessionTurnProcessedPayload,
  StreamStatusPayload,
  TtsStreamPayload,
} from '@/types/ws-events';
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

function assertCandidateEventAcknowledged(
  ack: unknown,
  eventType: 'joined' | 'ready',
): void {
  if (
    typeof ack === 'object' &&
    ack !== null &&
    'acknowledged' in ack &&
    (ack as { acknowledged?: unknown }).acknowledged === true
  ) {
    return;
  }

  const reason =
    typeof ack === 'object' && ack !== null && 'error' in ack
      ? (ack as { error?: unknown }).error
      : undefined;
  throw new Error(
    `Interview workflow did not acknowledge ${eventType}${typeof reason === 'string' ? `: ${reason}` : ''}`,
  );
}

function persistedQuestionKey(sessionId: string): string {
  return `interview:current-question:${sessionId}`;
}

function persistQuestion(sessionId: string, question: SessionQuestion): void {
  try {
    window.sessionStorage.setItem(
      persistedQuestionKey(sessionId),
      JSON.stringify(question),
    );
  } catch {
    // Best-effort: quota exceeded / storage disabled only loses reload recovery.
  }
}

function readPersistedQuestion(sessionId: string): SessionQuestion | null {
  try {
    const raw = window.sessionStorage.getItem(persistedQuestionKey(sessionId));
    if (!raw) return null;
    const question = JSON.parse(raw) as SessionQuestion;
    if (!question.questionId || !question.turnId || !question.questionText) return null;
    return question;
  } catch {
    return null;
  }
}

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
  /** Live mic level store — subscribe with useAudioLevel where it is drawn. */
  audioLevelSource: AudioLevelSource;
  isClipping: boolean;
  audioInputs: AudioInputDevice[];
  selectedDeviceId: string | null;
  isPlaying: boolean;
  sendReady: () => Promise<void>;
  sendJoined: () => Promise<void>;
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
  /** Only the matching explicit gateway end can complete this TTS turn. */
  const activeTtsStreamIdRef = useRef<number | null>(null);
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

  /**
   * A receipt is a fast-path only.  Reconnect/reload first checks the durable
   * submission row, then keeps the UI in processing until the next question
   * is replayed or a terminal rejection is known.
   */
  const recoverAnswerSubmission = useCallback(async () => {
    const snapshot = restorePersistedSubmission();
    if (!snapshot) return;

    const retainProcessing = () => {
      answerRefs.submittedTurnIdsRef.current.add(snapshot.turnId);
      beginProcessing();
    };

    try {
      const recovered = await getAnswerSubmissionRecovery(
        sessionId,
        snapshot.submissionId,
      );
      if (!recovered) {
        // A stale browser entry (for example after a local reset) must not
        // block a new interview turn forever.
        clearPersistedSubmission();
        clearLastAnswerSubmission();
        return;
      }
      if (recovered.submission_id !== snapshot.submissionId) return;
      if (recovered.status === 'rejected') {
        clearPersistedSubmission();
        clearLastAnswerSubmission();
        failProcessing();
        return;
      }
      // pending/delivering/retry_wait/signaled/processed all wait for the
      // workflow's next durable question.  No re-POST is issued after reload.
      retainProcessing();
    } catch {
      // Network loss cannot invalidate a committed HTTP write.  Preserve the
      // submission identity and let a later reconnect retry this DB read.
      retainProcessing();
    }
  }, [
    answerRefs,
    beginProcessing,
    clearPersistedSubmission,
    clearLastAnswerSubmission,
    failProcessing,
    restorePersistedSubmission,
    sessionId,
  ]);

  useEffect(() => {
    void recoverAnswerSubmission();
    const handleConnect = () => void recoverAnswerSubmission();
    socketOn('connect', handleConnect);
    return () => socketOff('connect', handleConnect);
  }, [recoverAnswerSubmission, socketOn, socketOff]);

  // When TTS starts: clear timers. When TTS stops and not processing: re-arm listen.
  // Emit tts:playback_finished on every TTS stop so gateway rotates the listening
  // stream onto the *main* question (soft-turn encourage/clarify/redirect/followup/confirm IDs
  // must not become assembly keys). Also finalizes concluding handshake.
  useEffect(() => {
    if (wasTtsPlayingRef.current && !isTTSPlaying) {
      echoGuardUntilRef.current = Date.now() + 1000;
      const current = useInterviewSessionStore.getState().currentQuestion;
      const mainId = answerRefs.mainQuestionRef.current?.questionId;
      const qid = mainId || current?.questionId || '';
      socketEmit('tts:playback_finished', {
        sessionId,
        questionId: qid || undefined,
        turnId: current?.turnId,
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

  const sendReady = useCallback(async () => {
    const ack = await socketEmitWithAck('session:ready', { sessionId });
    assertCandidateEventAcknowledged(ack, 'ready');
  }, [socketEmitWithAck, sessionId]);

  const sendJoined = useCallback(async () => {
    const ack = await socketEmitWithAck('session:joined', { sessionId });
    assertCandidateEventAcknowledged(ack, 'joined');
  }, [socketEmitWithAck, sessionId]);

  // useSocket restores `session:join` after a transport reconnect. Re-send the
  // idempotent joined signal once the room is active so Redis-backed pending
  // questions are replayed even when the reconnect lands on another Gateway.
  useEffect(() => {
    if (!autoStartMic) return;
    const handleConnected = (payload: unknown) => {
      if (
        typeof payload === 'object' &&
        payload !== null &&
        (payload as { status?: unknown }).status === 'connected'
      ) {
        void sendJoined().catch(() => undefined);
      }
    };
    socketOn('stream:status', handleConnected);
    return () => socketOff('stream:status', handleConnected);
  }, [autoStartMic, sendJoined, socketOn, socketOff]);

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
      const alreadyReceived = useInterviewSessionStore
        .getState()
        .questions.some((question) => question.turnId === data.turnId);
      if (alreadyReceived) {
        socketEmit('session:question_ack', { turnId: data.turnId });
        return;
      }
      const next: SessionQuestion = {
        questionId: data.questionId,
        turnId: data.turnId,
        questionText: data.questionText,
        receivedAt: Date.now(),
        topic: data.topic,
      };
      addQuestion(next);
      // The question is in the store, so the UI owns it: ACK unconditionally.
      // Persisting for same-tab reload is best-effort — a full or blocked
      // sessionStorage must not leave the gateway replaying this turn forever.
      // Repeated WebSocket replays send the same ACK safely.
      persistQuestion(sessionId, next);
      socketEmit('session:question_ack', { turnId: next.turnId });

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
        data.topic === 'acknowledge' ||
        data.topic === 'meta';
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
      submittedTurnIdsRef.current.delete(next.turnId);
      lastFinalAtRef.current = null;
      lastAnswerSubmissionRef.current = null;
      clearPersistedSubmission();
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
      clearPendingCommit();
      latestPartialRef.current = '';
      setPartialTranscript('');
      resetAnswerBuffers();
      endProcessing();
      suspendPlayback();
    };

    const handleSessionResumed = () => {
      isConcludingRef.current = false;
      proctorPausedRef.current = false;
      suppressTtsRef.current = false;
      latestPartialRef.current = '';
      setPartialTranscript('');
      // Clear the "already encouraged" gate so that if the session was paused
      // while a no-answer encourage sub-turn was pending, the silence timer can
      // fire again after resume and eventually advance to the next question.
      silentEncouragedMainTurnRef.current.clear();
      resumePlayback();
    };

    const handleSessionConcluding = () => {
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

    const handleStreamStatus = (payload: unknown) => {
      const status = (payload as StreamStatusPayload | null)?.status;
      if (status === 'checking_microphone') {
        // Audio packet silence is ambiguous: the candidate may be thinking or
        // the browser recorder may need attention. Do not turn it into another
        // `session:no_answer` and accidentally close a still-recoverable turn.
        clearListenTimers();
        clearPendingCommit();
        return;
      }
      if (
        status === 'connected' &&
        !proctorPausedRef.current &&
        !isConcludingRef.current &&
        !isProcessingRef.current &&
        !useInterviewSessionStore.getState().isTTSPlaying
      ) {
        armListenTimers();
      }
    };

    const isCurrentTranscriptTurn = (payload: unknown): boolean => {
      const eventTurnId = String(
        (payload as { turnId?: unknown })?.turnId ?? '',
      ).trim();
      if (!eventTurnId) return false; // turnId is required after migration
      const currentTurnId = useInterviewSessionStore.getState().currentQuestion?.turnId;
      return eventTurnId === currentTurnId;
    };

    const handlePartialTranscript = (payload: unknown) => {
      if (!isCurrentTranscriptTurn(payload)) {
        console.info('[interview] transcript:partial ignored (stale turn)', {
          eventTurnId: (payload as { turnId?: string })?.turnId,
        });
        return;
      }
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
      if (!isCurrentTranscriptTurn(payload)) {
        console.info('[interview] transcript:final ignored (stale turn)', {
          eventTurnId: (payload as { turnId?: string })?.turnId,
        });
        return;
      }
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

    const handleTtsStream = (payload: unknown) => {
      const data = payload as Partial<TtsStreamPayload>;
      const streamId = data.streamId;
      if (
        data.sessionId !== sessionId ||
        typeof streamId !== 'number' ||
        !Number.isSafeInteger(streamId)
      ) return;
      if (data.status === 'started') {
        activeTtsStreamIdRef.current = streamId;
        beginStream();
        return;
      }
      if (
        data.status === 'ended' &&
        activeTtsStreamIdRef.current === streamId
      ) {
        activeTtsStreamIdRef.current = null;
        markStreamEnded();
      }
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

    // Unlike session:processing, this arrives only after Temporal classified
    // the stable submission. Ignore an old receipt after a reconnect/new turn.
    const handleTurnProcessed = (payload: unknown) => {
      const data = payload as SessionTurnProcessedPayload;
      const active = lastAnswerSubmissionRef.current;
      if (!active || data?.submissionId !== active.submissionId) return;
      if (data.status === 'accepted' || data.status === 'duplicate') {
        if (isProcessingRef.current) armProcessingSafetyRef.current();
        return;
      }
      if (data.status === 'STALE_TURN' || data.status === 'failed') {
        clearPersistedSubmission();
        lastAnswerSubmissionRef.current = null;
        failProcessing();
      }
    };

    socketOn('session:question', handleQuestion);
    socketOn('session:interrupted', handleSessionInterrupted);
    socketOn('session:resumed', handleSessionResumed);
    socketOn('session:concluding', handleSessionConcluding);
    socketOn('session:terminated', handleSessionTerminated);
    socketOn('session:processing', handleSessionProcessing);
    socketOn('session:turn_processed', handleTurnProcessed);
    socketOn('stream:status', handleStreamStatus);
    socketOn('transcript:partial', handlePartialTranscript);
    socketOn('transcript:final', handleFinalTranscript);
    socketOn('audio:response', handleAudioResponse);
    socketOn('tts:stream', handleTtsStream);
    socketOn('session:complete', handleSessionComplete);

    return () => {
      socketOff('session:question', handleQuestion);
      socketOff('session:interrupted', handleSessionInterrupted);
      socketOff('session:resumed', handleSessionResumed);
      socketOff('session:concluding', handleSessionConcluding);
      socketOff('session:terminated', handleSessionTerminated);
      socketOff('session:processing', handleSessionProcessing);
      socketOff('session:turn_processed', handleTurnProcessed);
      socketOff('stream:status', handleStreamStatus);
      socketOff('transcript:partial', handlePartialTranscript);
      socketOff('transcript:final', handleFinalTranscript);
      socketOff('audio:response', handleAudioResponse);
      socketOff('tts:stream', handleTtsStream);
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
    socketEmit,
    sessionId,
    addQuestion,
    setPartialTranscript,
    enqueueChunk,
    beginStream,
    markStreamEnded,
    stopPlayback,
    suspendPlayback,
    resumePlayback,
    completeSession,
    failSession,
    setConcluding,
    stopRecording,
    clearProcessingSafetyTimer,
    clearPersistedSubmission,
    armListenTimers,
    armSilenceTimer,
    armPostFinalGrace,
    endProcessing,
    failProcessing,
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
  }, [answerRefs, clearListenTimers, clearPendingCommit, submitAnswerFromTranscript]);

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
    submitCurrentAnswer,
    unlockAudio,
  };
}
