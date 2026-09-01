'use client';

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  type MutableRefObject,
} from 'react';
import { useInterviewSessionStore } from '@/stores/interview-session-store';
import { apiFetch } from '@/lib/api-client';
import {
  SERVER_TRAILING_SILENCE_MS,
  emitInterviewSlo,
} from '@/lib/interview-slo';
import type { SessionQuestion } from '@/types/session';
import { translate } from '@/lib/i18n';
import type { Locale } from '@/types/i18n';
import {
  END_TURN_SILENCE_MS,
  MAX_NO_ANSWER_PER_QUESTION,
  PROCESSING_SAFETY_MS,
} from '@/lib/interview/timing';
import {
  isSubstantiveAnswer,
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

export type EndpointingPath =
  | 'post_final_grace'
  | 'end_turn_safety'
  | 'max_listen'
  | 'no_answer';

export interface InterviewAnswerSubmitRefs {
  submittedTurnIdsRef: MutableRefObject<Set<string>>;
  noAnswerSentForTurnRef: MutableRefObject<string | null>;
  isProcessingRef: MutableRefObject<boolean>;
  answerBufferRef: MutableRefObject<string>;
  latestPartialRef: MutableRefObject<string>;
  hasSubstantiveSpeechRef: MutableRefObject<boolean>;
  mainQuestionRef: MutableRefObject<SessionQuestion | null>;
  lastFinalAtRef: MutableRefObject<number | null>;
  endpointingPathRef: MutableRefObject<EndpointingPath>;
  postStartedAtRef: MutableRefObject<number | null>;
  postQuestionIdRef: MutableRefObject<string | null>;
  firstTtsLoggedForPostRef: MutableRefObject<boolean>;
  lastAnswerSubmissionRef: MutableRefObject<TrackedAnswerSubmission | null>;
  processingRetryUsedRef: MutableRefObject<string | null>;
  /** Per MAIN question → count of `session:no_answer` already emitted (tiered silence). */
  silentEncouragedMainTurnRef: MutableRefObject<Map<string, number>>;
  armProcessingSafetyRef: MutableRefObject<() => void>;
}

/** Only durable routing identity/metadata is kept in sessionStorage, never answer text. */
export interface PersistedAnswerSubmission {
  submissionId: string;
  turnId: string;
  questionId: string;
  questionIndex: number;
  questionText: string;
  answerDurationMs: number;
}

interface TrackedAnswerSubmission extends PersistedAnswerSubmission {
  answerText: string;
  /** Reloaded state has no answer text, so it must not create a second POST. */
  retryable: boolean;
}

function persistedSubmissionKey(sessionId: string): string {
  return `interview:answer-submission:${sessionId}`;
}

export function readPersistedAnswerSubmission(
  sessionId: string,
): PersistedAnswerSubmission | null {
  try {
    const raw = window.sessionStorage.getItem(persistedSubmissionKey(sessionId));
    if (!raw) return null;
    const value = JSON.parse(raw) as PersistedAnswerSubmission;
    if (!value.submissionId || !value.questionId || !value.turnId) return null;
    return value;
  } catch {
    return null;
  }
}

function persistAnswerSubmission(
  sessionId: string,
  value: PersistedAnswerSubmission,
): void {
  try {
    window.sessionStorage.setItem(persistedSubmissionKey(sessionId), JSON.stringify(value));
  } catch {
    // The database remains the source of truth if storage is unavailable.
  }
}

function removePersistedAnswerSubmission(sessionId: string): void {
  try {
    window.sessionStorage.removeItem(persistedSubmissionKey(sessionId));
  } catch {
    // Ignore private-browsing/storage policy failures.
  }
}

function createSubmissionId(): string {
  const randomUUID = globalThis.crypto?.randomUUID;
  if (typeof randomUUID === 'function') return randomUUID.call(globalThis.crypto);
  // Kept only for older WebViews. The value remains stable because it is
  // captured in lastAnswerSubmissionRef and reused by retrySubmitAnswer.
  return `submission-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

interface UseInterviewAnswerSubmitOptions {
  sessionId: string;
  socketEmit: (event: string, ...args: unknown[]) => void;
  pauseSending: () => void;
  /** Wired by orchestrator to endpointing.armListenTimers. */
  armListenTimersRef: MutableRefObject<() => void>;
  /** Wired by orchestrator to endpointing.clearListenTimers. */
  clearListenTimersRef: MutableRefObject<() => void>;
  proctorPausedRef: MutableRefObject<boolean>;
  /** Speech-clock start (ms since epoch) for answer_duration_ms. */
  listenStartedAtRef: MutableRefObject<number | null>;
}

/**
 * Answer POST / no-answer emit / processing safety for the live interview loop.
 *
 * Owns turn-submission state (submitted set, answer buffers, processing latch)
 * and exposes refs so endpointing + socket handlers can coordinate without
 * duplicating mutable state.
 */
export function useInterviewAnswerSubmit({
  sessionId,
  socketEmit,
  pauseSending,
  armListenTimersRef,
  clearListenTimersRef,
  proctorPausedRef,
  listenStartedAtRef,
}: UseInterviewAnswerSubmitOptions) {
  const setPartialTranscript = useInterviewSessionStore((s) => s.setPartialTranscript);
  const addFinalTranscript = useInterviewSessionStore((s) => s.addFinalTranscript);
  const setProcessing = useInterviewSessionStore((s) => s.setProcessing);

  const submittedTurnIdsRef = useRef(new Set<string>());
  const noAnswerSentForTurnRef = useRef<string | null>(null);
  const processingSafetyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latestPartialRef = useRef('');
  const answerBufferRef = useRef('');
  const hasSubstantiveSpeechRef = useRef(false);
  const isProcessingRef = useRef(false);
  const mainQuestionRef = useRef<SessionQuestion | null>(null);
  const lastFinalAtRef = useRef<number | null>(null);
  const endpointingPathRef = useRef<EndpointingPath>('end_turn_safety');
  const postStartedAtRef = useRef<number | null>(null);
  const postQuestionIdRef = useRef<string | null>(null);
  const firstTtsLoggedForPostRef = useRef(false);
  const lastAnswerSubmissionRef = useRef<TrackedAnswerSubmission | null>(null);
  const processingRetryUsedRef = useRef<string | null>(null);
  const retrySubmitAnswerRef = useRef<() => void>(() => {});
  const armProcessingSafetyRef = useRef<() => void>(() => {});
  const silentEncouragedMainTurnRef = useRef(new Map<string, number>());

  const clearProcessingSafetyTimer = useCallback(() => {
    if (processingSafetyTimerRef.current !== null) {
      clearTimeout(processingSafetyTimerRef.current);
      processingSafetyTimerRef.current = null;
    }
  }, []);

  const resetAnswerBuffers = useCallback(() => {
    answerBufferRef.current = '';
    latestPartialRef.current = '';
    hasSubstantiveSpeechRef.current = false;
  }, []);

  const restorePersistedSubmission = useCallback((): PersistedAnswerSubmission | null => {
    const persisted = readPersistedAnswerSubmission(sessionId);
    if (!persisted) return null;
    lastAnswerSubmissionRef.current = {
      ...persisted,
      answerText: '',
      retryable: false,
    };
    return persisted;
  }, [sessionId]);

  const clearPersistedSubmission = useCallback(() => {
    removePersistedAnswerSubmission(sessionId);
  }, [sessionId]);

  const clearLastAnswerSubmission = useCallback(() => {
    lastAnswerSubmissionRef.current = null;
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
    // Don't nag "repeat your answer" while proctor-paused — the pipeline is
    // intentionally silent until the candidate resumes.
    if (
      typeof window !== 'undefined' &&
      !proctorPausedRef.current
    ) {
      interviewToast('toast.interviewerSlow', 'warning');
    }
    if (!useInterviewSessionStore.getState().isTTSPlaying) {
      armListenTimersRef.current();
    }
  }, [setProcessing, armListenTimersRef, proctorPausedRef]);

  /**
   * Arm (or re-arm) the processing safety net. On timeout, silently retry the
   * POST once (network/gateway hiccup), then unlock with a toast so the
   * candidate is never stuck staring at a frozen interviewer.
   */
  const armProcessingSafety = useCallback(() => {
    clearProcessingSafetyTimer();
    processingSafetyTimerRef.current = setTimeout(() => {
      processingSafetyTimerRef.current = null;
      if (!isProcessingRef.current) return;
      if (proctorPausedRef.current) {
        // Stay in processing visually until resume — do not spam retry toasts.
        armProcessingSafetyRef.current();
        return;
      }
      const submission = lastAnswerSubmissionRef.current;
      const currentTurnId =
        useInterviewSessionStore.getState().currentQuestion?.questionId ?? null;
      if (
        submission &&
        submission.turnId === currentTurnId &&
        processingRetryUsedRef.current !== submission.turnId
      ) {
        processingRetryUsedRef.current = submission.turnId;
        // Silent retry — toast only on final failProcessing.
        retrySubmitAnswerRef.current();
        return;
      }
      failProcessing();
    }, PROCESSING_SAFETY_MS);
  }, [clearProcessingSafetyTimer, failProcessing, proctorPausedRef]);

  useEffect(() => {
    armProcessingSafetyRef.current = armProcessingSafety;
  }, [armProcessingSafety]);

  const beginProcessing = useCallback(() => {
    isProcessingRef.current = true;
    setProcessing(true);
    clearListenTimersRef.current();
    pauseSending();
    armProcessingSafety();
  }, [setProcessing, clearListenTimersRef, pauseSending, armProcessingSafety]);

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
    // Tiered silence: keep reporting continued silence so the SERVER can climb
    // its escalation ladder (nudge #1 → softer nudge #2 → auto-advance) instead
    // of the AI going silent forever after a single nudge. Stop only at the
    // client safety cap (server should have advanced to a new question by then).
    const priorNoAnswers = silentEncouragedMainTurnRef.current.get(mainTurnId) ?? 0;
    if (priorNoAnswers >= MAX_NO_ANSWER_PER_QUESTION) {
      armListenTimersRef.current();
      return;
    }
    const turnId = question.questionId;
    if (submittedTurnIdsRef.current.has(turnId)) return;
    if (noAnswerSentForTurnRef.current === turnId) return;
    noAnswerSentForTurnRef.current = turnId;
    silentEncouragedMainTurnRef.current.set(mainTurnId, priorNoAnswers + 1);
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
  }, [
    socketEmit,
    sessionId,
    beginProcessing,
    resetAnswerBuffers,
    setPartialTranscript,
    proctorPausedRef,
    armListenTimersRef,
  ]);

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
      const started = listenStartedAtRef.current;
      const answerDurationMs =
        started != null
          ? Math.min(120_000, Math.max(0, Date.now() - started))
          : 0;
      listenStartedAtRef.current = null;
      const submissionId = createSubmissionId();
      lastAnswerSubmissionRef.current = {
        submissionId,
        turnId,
        questionId: main.questionId,
        questionIndex: state.currentQuestionIndex,
        questionText: main.questionText,
        answerText: trimmed,
        answerDurationMs,
        retryable: true,
      };
      persistAnswerSubmission(sessionId, {
        submissionId,
        turnId,
        questionId: main.questionId,
        questionIndex: state.currentQuestionIndex,
        questionText: main.questionText,
        answerDurationMs,
      });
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
            question_id: main.questionId,
            submission_id: submissionId,
            question_text: main.questionText,
            answer_text: trimmed,
            answer_duration_ms: answerDurationMs,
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
      proctorPausedRef,
      armListenTimersRef,
      listenStartedAtRef,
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
    // Recovery restores identity only, not the candidate's answer text.  Do
    // not generate a new submission after reload; keep waiting for the
    // durable relay/receipt instead.
    if (!submission.retryable) {
      armProcessingSafety();
      return;
    }
    // Silent retry — no "reconnecting" toast on the first safety timeout.
    // session:processing heartbeats already re-arm the window.
    void (async () => {
      try {
        const res = await apiFetch('/interviews/answers', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            session_id: sessionId,
            question_index: submission.questionIndex,
            question_id: submission.questionId,
            submission_id: submission.submissionId,
            question_text: submission.questionText,
            answer_text: submission.answerText,
            answer_duration_ms: submission.answerDurationMs,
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

  const refs: InterviewAnswerSubmitRefs = useMemo(
    () => ({
      submittedTurnIdsRef,
      noAnswerSentForTurnRef,
      isProcessingRef,
      answerBufferRef,
      latestPartialRef,
      hasSubstantiveSpeechRef,
      mainQuestionRef,
      lastFinalAtRef,
      endpointingPathRef,
      postStartedAtRef,
      postQuestionIdRef,
      firstTtsLoggedForPostRef,
      lastAnswerSubmissionRef,
      processingRetryUsedRef,
      silentEncouragedMainTurnRef,
      armProcessingSafetyRef,
    }),
    [],
  );

  return {
    submitAnswerFromTranscript,
    retrySubmitAnswer,
    emitNoAnswer,
    beginProcessing,
    endProcessing,
    failProcessing,
    armProcessingSafety,
    clearProcessingSafetyTimer,
    restorePersistedSubmission,
    clearPersistedSubmission,
    clearLastAnswerSubmission,
    resetAnswerBuffers,
    syncDraftTranscript,
    refs,
  };
}
