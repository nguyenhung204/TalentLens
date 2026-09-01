'use client';

import { useCallback, useRef, type MutableRefObject } from 'react';
import { useInterviewSessionStore } from '@/stores/interview-session-store';
import {
  NO_SPEECH_SILENCE_MS,
  END_TURN_SILENCE_MS,
  SHORT_POST_FINAL_GRACE_MS,
  OPEN_ENDED_POST_FINAL_GRACE_MS,
  MAX_TURN_LISTEN_MS,
} from '@/lib/interview/timing';
import {
  isSubstantiveAnswer,
  buildCommitText,
} from '@/lib/interview/transcript';
import type { EndpointingPath } from './use-interview-answer-submit';

const SUBMIT_ABORT_WINDOW_MS = 250;

interface UseInterviewEndpointingOptions {
  submitAnswerFromTranscript: (answerText: string) => Promise<boolean>;
  emitNoAnswer: () => void;
  isProcessingRef: MutableRefObject<boolean>;
  answerBufferRef: MutableRefObject<string>;
  latestPartialRef: MutableRefObject<string>;
  hasSubstantiveSpeechRef: MutableRefObject<boolean>;
  submittedTurnIdsRef: MutableRefObject<Set<string>>;
  noAnswerSentForTurnRef: MutableRefObject<string | null>;
  proctorPausedRef: MutableRefObject<boolean>;
  endpointingPathRef: MutableRefObject<EndpointingPath>;
}

/**
 * Dual-Timer endpointing for the live interview loop:
 * silence / max-listen / post-final grace / pending commit / advanceOnListenTimeout.
 *
 * Pure timing + commit-arming; answer POST / no_answer live in
 * useInterviewAnswerSubmit.
 */
export function useInterviewEndpointing({
  submitAnswerFromTranscript,
  emitNoAnswer,
  isProcessingRef,
  answerBufferRef,
  latestPartialRef,
  hasSubstantiveSpeechRef,
  submittedTurnIdsRef,
  noAnswerSentForTurnRef,
  proctorPausedRef,
  endpointingPathRef,
}: UseInterviewEndpointingOptions) {
  const silenceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const maxListenTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const listeningQuestionIdRef = useRef<string | null>(null);
  const pendingCommitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingCommitRef = useRef<{
    id: number;
    turnId: string;
    text: string;
  } | null>(null);
  const pendingCommitSeqRef = useRef(0);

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
  }, [
    submitAnswerFromTranscript,
    emitNoAnswer,
    clearPendingCommit,
    proctorPausedRef,
    isProcessingRef,
    answerBufferRef,
    latestPartialRef,
  ]);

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
  }, [
    clearSilenceTimer,
    advanceOnListenTimeout,
    proctorPausedRef,
    isProcessingRef,
    noAnswerSentForTurnRef,
    submittedTurnIdsRef,
    hasSubstantiveSpeechRef,
    endpointingPathRef,
  ]);

  const getPostFinalGraceMs = useCallback((topic?: string): number => {
    const softTopic =
      topic === 'encourage' ||
      topic === 'clarify' ||
      topic === 'redirect' ||
      topic === 'follow_up' ||
      topic === 'confirm' ||
      topic === 'acknowledge' ||
      topic === 'meta';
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
  }, [
    clearSilenceTimer,
    advanceOnListenTimeout,
    getPostFinalGraceMs,
    proctorPausedRef,
    isProcessingRef,
    noAnswerSentForTurnRef,
    submittedTurnIdsRef,
    endpointingPathRef,
  ]);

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
  }, [
    clearMaxListenTimer,
    advanceOnListenTimeout,
    proctorPausedRef,
    isProcessingRef,
    noAnswerSentForTurnRef,
    submittedTurnIdsRef,
    endpointingPathRef,
  ]);

  const armListenTimers = useCallback(() => {
    if (proctorPausedRef.current) return;
    armSilenceTimer();
    armMaxListenTimer();
  }, [armSilenceTimer, armMaxListenTimer, proctorPausedRef]);

  return {
    armSilenceTimer,
    armPostFinalGrace,
    armMaxListenTimer,
    armListenTimers,
    clearSilenceTimer,
    clearMaxListenTimer,
    clearListenTimers,
    clearPendingCommit,
    advanceOnListenTimeout,
    listeningQuestionIdRef,
  };
}
