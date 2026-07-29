'use client';

import { useEffect, useCallback, useRef, useMemo } from 'react';
import { useSocket } from './use-socket';
import { useAudioRecorder } from './use-audio-recorder';
import { useTTSPlayer } from './use-tts-player';
import { useFlowControl } from './use-flow-control';
import { useInterviewSessionStore } from '@/stores/interview-session-store';
import { apiFetch } from '@/lib/api-client';
import {
  SERVER_TRAILING_SILENCE_MS,
  emitInterviewSlo,
} from '@/lib/interview-slo';
import type { SessionQuestionPayload } from '@/types/ws-events';
import type { SessionQuestion } from '@/types/session';
import { translate } from '@/lib/i18n';
import type { Locale } from '@/types/i18n';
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

/** Interview language pinned by InterviewLocaleProvider / invite prep flow. */
function activeInterviewLocale(): Locale {
  if (typeof document === 'undefined') return 'en';
  return document.documentElement.lang?.toLowerCase().startsWith('vi')
    ? 'vi'
    : 'en';
}

function interviewToast(
  key: 'toast.interviewerSlow' | 'toast.reconnecting',
  type: 'warning' | 'info',
) {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(
    new CustomEvent('interview:toast', {
      detail: {
        message: translate(activeInterviewLocale(), key),
        type,
      },
    }),
  );
}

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
const SUBMIT_ABORT_WINDOW_MS = 250;

interface UseInterviewSessionOptions {
  token: string;
  sessionId: string;
  autoStartMic?: boolean;
}

interface UseInterviewSessionReturn {
  startRecording: () => Promise<void>;
  stopRecording: () => void;
  stopPlayback: () => void;
  pauseIncomingAudio: () => void;
  resumeIncomingAudio: () => void;
  isRecording: boolean;
  permissionDenied: boolean;
  audioLevel: number;
  isPlaying: boolean;
  sendReady: () => void;
  sendJoined: () => void;
  unlockAudio: () => void;
}

/**
 * Orchestrates interview session: socket events, audio streaming, TTS.
 * Silence-gated commit: accumulate STT finals, POST only after end-turn silence.
 */
export function useInterviewSession({
  token,
  sessionId,
  autoStartMic = false,
}: UseInterviewSessionOptions): UseInterviewSessionReturn {
  const addQuestion = useInterviewSessionStore((s) => s.addQuestion);
  const setPartialTranscript = useInterviewSessionStore((s) => s.setPartialTranscript);
  const addFinalTranscript = useInterviewSessionStore((s) => s.addFinalTranscript);
  const setProcessing = useInterviewSessionStore((s) => s.setProcessing);
  const completeSession = useInterviewSessionStore((s) => s.completeSession);
  const setConcluding = useInterviewSessionStore((s) => s.setConcluding);
  const questions = useInterviewSessionStore((s) => s.questions);

  const questionsRef = useRef(questions);
  useEffect(() => {
    questionsRef.current = questions;
  }, [questions]);

  const { emit: socketEmit, on: socketOn, off: socketOff } = useSocket({
    token,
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

  const {
    startRecording,
    stopRecording,
    pauseSending,
    resumeSending,
    isRecording,
    permissionDenied,
    audioLevel,
  } = useAudioRecorder({ onChunk });

  const { enqueueChunk, isPlaying, unlockAudio, stopPlayback, suspendPlayback, resumePlayback } =
    useTTSPlayer();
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
    const resumeTimer = window.setTimeout(() => {
      resumeSending();
    }, 400);
    return () => window.clearTimeout(resumeTimer);
  }, [isTTSPlaying, isProcessing, pauseSending, resumeSending, autoStartMic]);

  const submittedTurnIdsRef = useRef(new Set<string>());
  const noAnswerSentForTurnRef = useRef<string | null>(null);
  const silenceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const maxListenTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const processingSafetyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const listeningQuestionIdRef = useRef<string | null>(null);
  const latestPartialRef = useRef('');
  const answerBufferRef = useRef('');
  const hasSubstantiveSpeechRef = useRef(false);
  const isProcessingRef = useRef(false);
  const armListenTimersRef = useRef<() => void>(() => {});
  /** Main interview question — not encourage/clarify UI turns. */
  const mainQuestionRef = useRef<SessionQuestion | null>(null);
  /** Dual-Timer SLO: when last substantive transcript:final arrived. */
  const lastFinalAtRef = useRef<number | null>(null);
  /** Drop TTS while proctor-paused so leftover gateway chunks cannot keep talking. */
  const suppressTtsRef = useRef(false);
  /**
   * Proctor / fullscreen-exit pause latch. Distinct from Ready barge-in:
   * while true, session:question must NOT resumePlayback (that invert caused
   * "exit fullscreen → AI keeps talking").
   */
  const proctorPausedRef = useRef(false);
  /** Dual-Timer SLO: which silence path armed the commit. */
  const endpointingPathRef = useRef<
    'post_final_grace' | 'end_turn_safety' | 'max_listen' | 'no_answer'
  >('end_turn_safety');
  /** POST → first TTS chunk SLO. */
  const postStartedAtRef = useRef<number | null>(null);
  const postQuestionIdRef = useRef<string | null>(null);
  const firstTtsLoggedForPostRef = useRef(false);
  /** Last answer POSTed, for one-shot auto-retry if the AI never responds. */
  const lastAnswerSubmissionRef = useRef<{
    turnId: string;
    questionIndex: number;
    questionText: string;
    answerText: string;
  } | null>(null);
  const processingRetryUsedRef = useRef<string | null>(null);
  const retrySubmitAnswerRef = useRef<() => void>(() => {});
  const armProcessingSafetyRef = useRef<() => void>(() => {});
  const isConcludingRef = useRef(false);
  const wasTtsPlayingRef = useRef(false);
  const pendingCommitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingCommitRef = useRef<{
    id: number;
    turnId: string;
    text: string;
  } | null>(null);
  const pendingCommitSeqRef = useRef(0);
  const silentEncouragedMainTurnRef = useRef(new Set<string>());

  const clearSilenceTimer = useCallback(() => {
    if (silenceTimerRef.current !== null) {
      clearTimeout(silenceTimerRef.current);
      silenceTimerRef.current = null;
    }
  }, []);

  const clearMaxListenTimer = useCallback(() => {
    if (maxListenTimerRef.current !== null) {
      clearTimeout(maxListenTimerRef.current);
      maxListenTimerRef.current = null;
    }
  }, []);

  const clearProcessingSafetyTimer = useCallback(() => {
    if (processingSafetyTimerRef.current !== null) {
      clearTimeout(processingSafetyTimerRef.current);
      processingSafetyTimerRef.current = null;
    }
  }, []);

  const clearListenTimers = useCallback(() => {
    clearSilenceTimer();
    clearMaxListenTimer();
  }, [clearSilenceTimer, clearMaxListenTimer]);

  const clearPendingCommit = useCallback(() => {
    if (pendingCommitTimerRef.current !== null) {
      clearTimeout(pendingCommitTimerRef.current);
      pendingCommitTimerRef.current = null;
    }
    pendingCommitRef.current = null;
  }, []);

  const resetAnswerBuffers = useCallback(() => {
    answerBufferRef.current = '';
    latestPartialRef.current = '';
    hasSubstantiveSpeechRef.current = false;
  }, []);

  const syncDraftTranscript = useCallback(() => {
    const draft = buildCommitText(answerBufferRef.current, latestPartialRef.current);
    const display = draft.length > 280 ? `…${draft.slice(-280)}` : draft;
    setPartialTranscript(display);
  }, [setPartialTranscript]);

  /**
   * Give up waiting on the AI: unlock the turn so the candidate can answer
   * again (removing it from the submitted set), and re-open the mic.
   */
  const failProcessing = useCallback(() => {
    isProcessingRef.current = false;
    setProcessing(false);
    const currentTurnId =
      useInterviewSessionStore.getState().currentQuestion?.questionId ?? null;
    if (currentTurnId) {
      submittedTurnIdsRef.current.delete(currentTurnId);
      noAnswerSentForTurnRef.current = null;
    }
    if (typeof window !== 'undefined') {
      interviewToast('toast.interviewerSlow', 'warning');
    }
    if (!useInterviewSessionStore.getState().isTTSPlaying) {
      armListenTimersRef.current();
    }
  }, [setProcessing]);

  /**
   * Arm (or re-arm) the processing safety net. On timeout, retry the POST once
   * (network/gateway hiccup), then fall back to unlocking the turn so the
   * candidate is never stuck staring at a frozen interviewer.
   */
  const armProcessingSafety = useCallback(() => {
    clearProcessingSafetyTimer();
    processingSafetyTimerRef.current = setTimeout(() => {
      processingSafetyTimerRef.current = null;
      if (!isProcessingRef.current) return;
      const submission = lastAnswerSubmissionRef.current;
      const currentTurnId =
        useInterviewSessionStore.getState().currentQuestion?.questionId ?? null;
      if (
        submission &&
        submission.turnId === currentTurnId &&
        processingRetryUsedRef.current !== submission.turnId
      ) {
        processingRetryUsedRef.current = submission.turnId;
        retrySubmitAnswerRef.current();
        return;
      }
      failProcessing();
    }, PROCESSING_SAFETY_MS);
  }, [clearProcessingSafetyTimer, failProcessing]);

  useEffect(() => {
    armProcessingSafetyRef.current = armProcessingSafety;
  }, [armProcessingSafety]);

  const beginProcessing = useCallback(() => {
    isProcessingRef.current = true;
    setProcessing(true);
    clearListenTimers();
    pauseSending();
    armProcessingSafety();
  }, [setProcessing, clearListenTimers, pauseSending, armProcessingSafety]);

  const endProcessing = useCallback(() => {
    clearProcessingSafetyTimer();
    isProcessingRef.current = false;
    setProcessing(false);
  }, [clearProcessingSafetyTimer, setProcessing]);

  const emitNoAnswer = useCallback(() => {
    // Never advance the workflow while the room is proctor-paused — submit
    // would 400 (session paused) and soft-turns would keep stacking silently.
    if (proctorPausedRef.current) return;
    if (isProcessingRef.current) return;
    const state = useInterviewSessionStore.getState();
    if (state.isTTSPlaying) return;
    const question = state.currentQuestion;
    if (!question || question.topic === 'greeting') return;
    const main = mainQuestionRef.current ?? question;
    const mainTurnId = main.questionId;
    if (silentEncouragedMainTurnRef.current.has(mainTurnId)) {
      armListenTimersRef.current();
      return;
    }
    const turnId = question.questionId;
    if (submittedTurnIdsRef.current.has(turnId)) return;
    if (noAnswerSentForTurnRef.current === turnId) return;
    noAnswerSentForTurnRef.current = turnId;
    silentEncouragedMainTurnRef.current.add(mainTurnId);
    endpointingPathRef.current = 'no_answer';
    beginProcessing();
    resetAnswerBuffers();
    setPartialTranscript('');
    socketEmit('session:no_answer', {
      questionId: turnId,
      questionIndex: state.currentQuestionIndex,
    });
    emitInterviewSlo({
      metric: 'endpointing',
      sessionId,
      questionId: turnId,
      path: 'no_answer',
      finalToPostMs: null,
      estimatedEosToPostMs: null,
      targetEosToPostMs: END_TURN_SILENCE_MS,
      at: Date.now(),
    });
    if (typeof window !== 'undefined') {
      console.info('[interview] session:no_answer', {
        questionId: turnId,
        mainQuestionId: main.questionId,
      });
    }
  }, [socketEmit, sessionId, beginProcessing, resetAnswerBuffers, setPartialTranscript]);

  const submitAnswerFromTranscript = useCallback(
    async (answerText: string) => {
      if (proctorPausedRef.current) return false;
      if (isProcessingRef.current) return false;
      const trimmed = answerText.trim();
      if (!isSubstantiveAnswer(trimmed)) return false;

      const state = useInterviewSessionStore.getState();
      if (state.isTTSPlaying) return false;

      const uiQuestion = state.currentQuestion;
      if (!uiQuestion || uiQuestion.topic === 'greeting') return false;

      const main = mainQuestionRef.current ?? uiQuestion;
      const turnId = uiQuestion.questionId;
      if (noAnswerSentForTurnRef.current === turnId) return false;
      if (submittedTurnIdsRef.current.has(turnId)) return false;

      submittedTurnIdsRef.current.add(turnId);
      lastAnswerSubmissionRef.current = {
        turnId,
        questionIndex: state.currentQuestionIndex,
        questionText: main.questionText,
        answerText: trimmed,
      };
      processingRetryUsedRef.current = null;
      const now = Date.now();
      const finalAt = lastFinalAtRef.current;
      const finalToPostMs =
        finalAt != null ? Math.max(0, now - finalAt) : null;
      const estimatedEosToPostMs =
        finalToPostMs != null
          ? SERVER_TRAILING_SILENCE_MS + finalToPostMs
          : null;
      emitInterviewSlo({
        metric: 'endpointing',
        sessionId,
        questionId: turnId,
        path: endpointingPathRef.current,
        finalToPostMs,
        estimatedEosToPostMs,
        targetEosToPostMs: END_TURN_SILENCE_MS,
        at: now,
      });
      postStartedAtRef.current = now;
      postQuestionIdRef.current = turnId;
      firstTtsLoggedForPostRef.current = false;
      beginProcessing();
      addFinalTranscript(trimmed.length > 2000 ? `${trimmed.slice(0, 2000)}…` : trimmed);
      resetAnswerBuffers();
      setPartialTranscript(trimmed.length > 280 ? `…${trimmed.slice(-280)}` : trimmed);

      try {
        const res = await apiFetch('/interviews/answers', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            session_id: sessionId,
            question_index: state.currentQuestionIndex,
            question_text: main.questionText,
            answer_text: trimmed,
          }),
        });
        if (!res.ok) {
          submittedTurnIdsRef.current.delete(turnId);
          endProcessing();
          if (!useInterviewSessionStore.getState().isTTSPlaying) {
            armListenTimersRef.current();
          }
          return false;
        }
        return true;
      } catch {
        submittedTurnIdsRef.current.delete(turnId);
        endProcessing();
        if (!useInterviewSessionStore.getState().isTTSPlaying) {
          armListenTimersRef.current();
        }
        return false;
      }
    },
    [
      sessionId,
      beginProcessing,
      endProcessing,
      addFinalTranscript,
      resetAnswerBuffers,
      setPartialTranscript,
    ],
  );

  /**
   * One-shot re-POST of the last answer when the AI never replied within the
   * safety window. On success we grant another window; on failure we unlock.
   */
  const retrySubmitAnswer = useCallback(() => {
    const submission = lastAnswerSubmissionRef.current;
    if (!submission) {
      failProcessing();
      return;
    }
    if (typeof window !== 'undefined') {
      interviewToast('toast.reconnecting', 'info');
    }
    void (async () => {
      try {
        const res = await apiFetch('/interviews/answers', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            session_id: sessionId,
            question_index: submission.questionIndex,
            question_text: submission.questionText,
            answer_text: submission.answerText,
          }),
        });
        if (!res.ok) throw new Error(`retry status ${res.status}`);
        // Pipeline is alive — grant another window for the LLM/TTS to return.
        armProcessingSafety();
      } catch {
        failProcessing();
      }
    })();
  }, [sessionId, failProcessing, armProcessingSafety]);

  useEffect(() => {
    retrySubmitAnswerRef.current = retrySubmitAnswer;
  }, [retrySubmitAnswer]);

  const advanceOnListenTimeout = useCallback(() => {
    if (proctorPausedRef.current) return;
    if (isProcessingRef.current) return;
    const latest = useInterviewSessionStore.getState();
    if (latest.isTTSPlaying || latest.isProcessing) return;
    if (latest.currentQuestion?.questionId !== listeningQuestionIdRef.current) {
      return;
    }
    const commitText = buildCommitText(
      answerBufferRef.current,
      latestPartialRef.current || latest.partialTranscript,
    );
    if (isSubstantiveAnswer(commitText)) {
      const turnId = latest.currentQuestion?.questionId;
      if (!turnId) return;
      clearPendingCommit();
      const id = ++pendingCommitSeqRef.current;
      pendingCommitRef.current = { id, turnId, text: commitText };
      pendingCommitTimerRef.current = setTimeout(() => {
        pendingCommitTimerRef.current = null;
        const pending = pendingCommitRef.current;
        if (!pending || pending.id !== id || pending.turnId !== turnId) return;
        pendingCommitRef.current = null;
        void submitAnswerFromTranscript(pending.text).then((ok) => {
          // Do not fall through to no_answer on paused-session 400s or while
          // proctor is latched — that races interrupt and advances ghost turns.
          if (!ok && !isProcessingRef.current && !proctorPausedRef.current) {
            emitNoAnswer();
          }
        });
      }, SUBMIT_ABORT_WINDOW_MS);
      return;
    }
    emitNoAnswer();
  }, [submitAnswerFromTranscript, emitNoAnswer, clearPendingCommit]);

  const armSilenceTimer = useCallback(() => {
    clearSilenceTimer();
    if (proctorPausedRef.current) return;
    if (isProcessingRef.current) return;
    const state = useInterviewSessionStore.getState();
    const question = state.currentQuestion;
    if (!question || question.topic === 'greeting') return;
    if (state.isTTSPlaying || state.isProcessing) return;
    const turnId = question.questionId;
    if (noAnswerSentForTurnRef.current === turnId) return;
    if (submittedTurnIdsRef.current.has(turnId)) return;
    listeningQuestionIdRef.current = turnId;
    // Before first substantive speech: long think timer.
    // After speech but before a final: keep END_TURN as a safety net only;
    // the post-final grace path is the primary Dual-Timer commit.
    const delay = hasSubstantiveSpeechRef.current
      ? END_TURN_SILENCE_MS
      : NO_SPEECH_SILENCE_MS;
    silenceTimerRef.current = setTimeout(() => {
      silenceTimerRef.current = null;
      endpointingPathRef.current = hasSubstantiveSpeechRef.current
        ? 'end_turn_safety'
        : 'no_answer';
      advanceOnListenTimeout();
    }, delay);
  }, [clearSilenceTimer, advanceOnListenTimeout]);

  const getPostFinalGraceMs = useCallback((topic?: string): number => {
    const softTopic =
      topic === 'encourage' ||
      topic === 'clarify' ||
      topic === 'redirect' ||
      topic === 'acknowledge';
    return softTopic ? SHORT_POST_FINAL_GRACE_MS : OPEN_ENDED_POST_FINAL_GRACE_MS;
  }, []);

  /**
   * Dual-Timer post-final grace: server already waited ~0.9s before final.
   * Client grace is adaptive (short 1.2s / open-ended 1.5s).
   */
  const armPostFinalGrace = useCallback(() => {
    clearSilenceTimer();
    if (proctorPausedRef.current) return;
    if (isProcessingRef.current) return;
    const state = useInterviewSessionStore.getState();
    const question = state.currentQuestion;
    if (!question || question.topic === 'greeting') return;
    if (state.isTTSPlaying || state.isProcessing) return;
    const turnId = question.questionId;
    if (noAnswerSentForTurnRef.current === turnId) return;
    if (submittedTurnIdsRef.current.has(turnId)) return;
    listeningQuestionIdRef.current = turnId;
    endpointingPathRef.current = 'post_final_grace';
    const delay = getPostFinalGraceMs(question.topic);
    silenceTimerRef.current = setTimeout(() => {
      silenceTimerRef.current = null;
      endpointingPathRef.current = 'post_final_grace';
      advanceOnListenTimeout();
    }, delay);
  }, [clearSilenceTimer, advanceOnListenTimeout, getPostFinalGraceMs]);

  /** Does not reset on partials — guarantees progress even with STT hallucinations. */
  const armMaxListenTimer = useCallback(() => {
    clearMaxListenTimer();
    if (proctorPausedRef.current) return;
    if (isProcessingRef.current) return;
    const state = useInterviewSessionStore.getState();
    const question = state.currentQuestion;
    if (!question || question.topic === 'greeting') return;
    if (state.isTTSPlaying || state.isProcessing) return;
    const turnId = question.questionId;
    if (noAnswerSentForTurnRef.current === turnId) return;
    if (submittedTurnIdsRef.current.has(turnId)) return;
    listeningQuestionIdRef.current = turnId;
    maxListenTimerRef.current = setTimeout(() => {
      maxListenTimerRef.current = null;
      endpointingPathRef.current = 'max_listen';
      advanceOnListenTimeout();
    }, MAX_TURN_LISTEN_MS);
  }, [clearMaxListenTimer, advanceOnListenTimeout]);

  const armListenTimers = useCallback(() => {
    if (proctorPausedRef.current) return;
    armSilenceTimer();
    armMaxListenTimer();
  }, [armSilenceTimer, armMaxListenTimer]);

  useEffect(() => {
    armListenTimersRef.current = armListenTimers;
  }, [armListenTimers]);

  // When TTS starts: clear timers. When TTS stops and not processing: re-arm listen.
  // If an answer was already buffered while TTS/gates blocked commit, use the
  // short post-final grace so we do not sit idle until max-listen / stream death.
  useEffect(() => {
    if (wasTtsPlayingRef.current && !isTTSPlaying && isConcludingRef.current) {
      socketEmit('tts:playback_finished', { sessionId });
    }
    wasTtsPlayingRef.current = isTTSPlaying;
    if (isTTSPlaying) {
      clearListenTimers();
      endProcessing();
      return;
    }
    if (isProcessingRef.current || useInterviewSessionStore.getState().isProcessing) {
      return;
    }
    const question = useInterviewSessionStore.getState().currentQuestion;
    if (!question || question.topic === 'greeting') {
      return;
    }
    if (hasSubstantiveSpeechRef.current && isSubstantiveAnswer(answerBufferRef.current)) {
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
    const handleQuestion = (payload: unknown) => {
      const data = payload as SessionQuestionPayload;
      const next: SessionQuestion = {
        questionId: data.questionId,
        questionText: data.questionText,
        receivedAt: Date.now(),
        topic: data.topic,
      };
      addQuestion(next);

      const soft =
        data.topic === 'greeting' ||
        data.topic === 'encourage' ||
        data.topic === 'clarify' ||
        data.topic === 'redirect' ||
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

    const handleSessionTerminated = (_payload: unknown) => {
      isConcludingRef.current = false;
      setConcluding(false);
      clearListenTimers();
      clearPendingCommit();
      endProcessing();
      completeSession();
    };

    const handlePartialTranscript = (payload: unknown) => {
      if (isProcessingRef.current) return;
      const state = useInterviewSessionStore.getState();
      if (state.isTTSPlaying || state.isProcessing) return;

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
          preview: String((payload as { text?: string })?.text ?? '').slice(0, 80),
        });
        return;
      }
      const state = useInterviewSessionStore.getState();
      if (state.isTTSPlaying || state.isProcessing) {
        console.info('[interview] transcript:final ignored (tts/processing gate)', {
          isTTSPlaying: state.isTTSPlaying,
          isProcessing: state.isProcessing,
          preview: String((payload as { text?: string })?.text ?? '').slice(0, 80),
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

  return {
    startRecording,
    stopRecording,
    stopPlayback,
    pauseIncomingAudio,
    resumeIncomingAudio,
    isRecording,
    permissionDenied,
    audioLevel,
    isPlaying,
    sendReady,
    sendJoined,
    unlockAudio,
  };
}
