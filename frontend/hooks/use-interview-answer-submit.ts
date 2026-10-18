'use client';

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  type MutableRefObject,
} from 'react';
import { useInterviewSessionStore } from '@/stores/interview-session-store';
import { buildCommitText } from '@/lib/interview/transcript';
import type { SessionQuestion } from '@/types/session';
import {
  readPersistedAnswerSubmission as readStoredAnswerSubmission,
  removePersistedAnswerSubmission,
} from './interview-answer/submission-storage';
import { createAnswerProcessingGuard } from './interview-answer/processing-guard';
import {
  emitNoAnswerForTurn,
  submitTranscriptForTurn,
} from './interview-answer/submission-actions';
import type {
  AnswerStartMark,
  EndpointingPath,
  InterviewAnswerSubmitRefs,
  PersistedAnswerSubmission,
  TrackedAnswerSubmission,
} from './interview-answer/types';

export type {
  EndpointingPath,
  InterviewAnswerSubmitRefs,
  PersistedAnswerSubmission,
} from './interview-answer/types';
export { readPersistedAnswerSubmission } from './interview-answer/submission-storage';

interface UseInterviewAnswerSubmitOptions {
  sessionId: string;
  socketEmit: (event: string, ...args: unknown[]) => void;
  pauseSending: () => void;
  armListenTimersRef: MutableRefObject<() => void>;
  clearListenTimersRef: MutableRefObject<() => void>;
  proctorPausedRef: MutableRefObject<boolean>;
  /** Speech-clock start (ms since epoch) for answer_duration_ms. */
  listenStartedAtRef: MutableRefObject<number | null>;
  /** Recording-clock ms when the mic opened for the turn (PiP anchor). */
  answerStartRef?: MutableRefObject<AnswerStartMark | null>;
}

/** Stable answer-submit facade for transcript, endpointing, and socket handlers. */
export function useInterviewAnswerSubmit({
  sessionId,
  socketEmit,
  pauseSending,
  armListenTimersRef,
  clearListenTimersRef,
  proctorPausedRef,
  listenStartedAtRef,
  answerStartRef,
}: UseInterviewAnswerSubmitOptions) {
  const setPartialTranscript = useInterviewSessionStore(
    (state) => state.setPartialTranscript,
  );
  const addFinalTranscript = useInterviewSessionStore(
    (state) => state.addFinalTranscript,
  );
  const setProcessing = useInterviewSessionStore((state) => state.setProcessing);

  // Ref ownership remains here because endpointing and socket handlers share
  // this mutable turn state. Focused modules receive commands, not ref objects.
  const submittedTurnIdsRef = useRef(new Set<string>());
  const noAnswerSentForTurnRef = useRef<string | null>(null);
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
  const armProcessingSafetyRef = useRef<() => void>(() => {});
  const silentEncouragedMainTurnRef = useRef(new Map<string, number>());

  const resetAnswerBuffers = useCallback(() => {
    answerBufferRef.current = '';
    latestPartialRef.current = '';
    hasSubstantiveSpeechRef.current = false;
  }, []);

  const syncDraftTranscript = useCallback(() => {
    const draft = buildCommitText(answerBufferRef.current, latestPartialRef.current);
    setPartialTranscript(draft.length > 280 ? `…${draft.slice(-280)}` : draft);
  }, [setPartialTranscript]);

  const restorePersistedSubmission = useCallback((): PersistedAnswerSubmission | null => {
    const persisted = readStoredAnswerSubmission(sessionId);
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

  const armListenTimers = useCallback(() => armListenTimersRef.current(), [
    armListenTimersRef,
  ]);
  const clearListenTimers = useCallback(
    () => clearListenTimersRef.current(),
    [clearListenTimersRef],
  );
  const isProctorPaused = useCallback(() => proctorPausedRef.current, [
    proctorPausedRef,
  ]);
  const isProcessing = useCallback(() => isProcessingRef.current, []);
  const setProcessingState = useCallback((processing: boolean) => {
    isProcessingRef.current = processing;
  }, []);
  const clearCurrentTurnSubmission = useCallback(() => {
    const currentTurnId =
      useInterviewSessionStore.getState().currentQuestion?.questionId ?? null;
    if (!currentTurnId) return;
    submittedTurnIdsRef.current.delete(currentTurnId);
    noAnswerSentForTurnRef.current = null;
  }, []);
  const getLastSubmission = useCallback(
    () => lastAnswerSubmissionRef.current,
    [],
  );
  const getRetriedTurnId = useCallback(
    () => processingRetryUsedRef.current,
    [],
  );
  const markTurnRetried = useCallback((turnId: string) => {
    processingRetryUsedRef.current = turnId;
  }, []);

  const processingGuardRef = useRef<ReturnType<
    typeof createAnswerProcessingGuard
  > | null>(null);

  useEffect(() => {
    const guard = createAnswerProcessingGuard({
      sessionId,
      pauseSending,
      setProcessing,
      armListenTimers,
      clearListenTimers,
      isProctorPaused,
      isProcessing,
      setProcessingState,
      clearCurrentTurnSubmission,
      getLastSubmission,
      getRetriedTurnId,
      markTurnRetried,
    });
    processingGuardRef.current = guard;
    return () => {
      guard.clearProcessingSafetyTimer();
      if (processingGuardRef.current === guard) processingGuardRef.current = null;
    };
  }, [
    armListenTimers,
    clearCurrentTurnSubmission,
    clearListenTimers,
    getLastSubmission,
    getRetriedTurnId,
    isProcessing,
    isProctorPaused,
    markTurnRetried,
    pauseSending,
    sessionId,
    setProcessing,
    setProcessingState,
  ]);

  const beginProcessing = useCallback(
    () => processingGuardRef.current?.beginProcessing(),
    [],
  );
  const endProcessing = useCallback(
    () => processingGuardRef.current?.endProcessing(),
    [],
  );
  const failProcessing = useCallback(
    () => processingGuardRef.current?.failProcessing(),
    [],
  );
  const retrySubmitAnswer = useCallback(
    () => processingGuardRef.current?.retrySubmitAnswer(),
    [],
  );
  const armProcessingSafety = useCallback(
    () => processingGuardRef.current?.armProcessingSafety(),
    [],
  );
  const clearProcessingSafetyTimer = useCallback(
    () => processingGuardRef.current?.clearProcessingSafetyTimer(),
    [],
  );

  useEffect(() => {
    armProcessingSafetyRef.current = armProcessingSafety;
  }, [armProcessingSafety]);

  const emitNoAnswer = useCallback(() => {
    emitNoAnswerForTurn({
      sessionId,
      socketEmit,
      beginProcessing,
      resetAnswerBuffers,
      setPartialTranscript,
      armListenTimersRef,
      proctorPausedRef,
      isProcessingRef,
      submittedTurnIdsRef,
      noAnswerSentForTurnRef,
      mainQuestionRef,
      silentEncouragedMainTurnRef,
      endpointingPathRef,
    });
  }, [
    armListenTimersRef,
    beginProcessing,
    proctorPausedRef,
    resetAnswerBuffers,
    sessionId,
    setPartialTranscript,
    socketEmit,
  ]);

  const submitAnswerFromTranscript = useCallback(
    (answerText: string, allowShort = false) =>
      submitTranscriptForTurn({
        sessionId,
        answerText,
        beginProcessing,
        endProcessing,
        addFinalTranscript,
        resetAnswerBuffers,
        setPartialTranscript,
        armListenTimersRef,
        proctorPausedRef,
        listenStartedAtRef,
        answerStartRef,
        isProcessingRef,
        submittedTurnIdsRef,
        noAnswerSentForTurnRef,
        mainQuestionRef,
        lastFinalAtRef,
        endpointingPathRef,
        postStartedAtRef,
        postQuestionIdRef,
        firstTtsLoggedForPostRef,
        lastAnswerSubmissionRef,
        processingRetryUsedRef,
        allowShort,
      }),
    [
      addFinalTranscript,
      armListenTimersRef,
      beginProcessing,
      endProcessing,
      listenStartedAtRef,
      answerStartRef,
      proctorPausedRef,
      resetAnswerBuffers,
      sessionId,
      setPartialTranscript,
    ],
  );

  const submitVoiceIntent = useCallback(
    (text: string) => {
      void submitAnswerFromTranscript(text, true);
    },
    [submitAnswerFromTranscript],
  );

  const refs = useMemo<InterviewAnswerSubmitRefs>(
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
    submitVoiceIntent,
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
