'use client';

import { useCallback, useRef, type MutableRefObject } from 'react';
import { useInterviewSessionStore } from '@/stores/interview-session-store';
import {
  NO_SPEECH_SILENCE_MS,
  resolveEndTurnSilenceMs,
  SHORT_POST_FINAL_GRACE_MS,
  OPEN_ENDED_POST_FINAL_GRACE_MS,
  MAX_TURN_LISTEN_MS,
} from '@/lib/interview/timing';
import {
  isSubstantiveAnswer,
  buildCommitText,
} from '@/lib/interview/transcript';
import { thinkHoldRemainingMs } from '@/lib/interview/think-time';
import type { EndpointingPath } from '@/features/interviews/types';
import type { FinishSession } from './interview-session/types';

const SUBMIT_ABORT_WINDOW_MS = 250;

interface UseInterviewEndpointingOptions {
  emitNoAnswer: () => void;
  isProcessingRef: MutableRefObject<boolean>;
  answerBufferRef: MutableRefObject<string>;
  latestPartialRef: MutableRefObject<string>;
  hasSubstantiveSpeechRef: MutableRefObject<boolean>;
  submittedTurnIdsRef: MutableRefObject<Set<string>>;
  noAnswerSentForTurnRef: MutableRefObject<string | null>;
  proctorPausedRef: MutableRefObject<boolean>;
  /** False while the room gate is not active: no listening window is open. */
  roomActiveRef: MutableRefObject<boolean>;
  /** A settling Finish click owns the turn: timers must not race it. */
  finishRef: MutableRefObject<FinishSession | null>;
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
  emitNoAnswer,
  isProcessingRef,
  answerBufferRef,
  latestPartialRef,
  hasSubstantiveSpeechRef,
  submittedTurnIdsRef,
  noAnswerSentForTurnRef,
  proctorPausedRef,
  roomActiveRef,
  finishRef,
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
    if (proctorPausedRef.current || !roomActiveRef.current) return;
    if (finishRef.current) return;
    if (isProcessingRef.current) return;
    const latest = useInterviewSessionStore.getState();
    if (latest.isTTSPlaying || latest.isProcessing) return;
    if (latest.currentQuestion?.turnId !== listeningQuestionIdRef.current) {
      return;
    }
    const commitText = buildCommitText(
      answerBufferRef.current,
      latestPartialRef.current || latest.partialTranscript,
    );
    if (isSubstantiveAnswer(commitText)) {
      // A natural pause is indistinguishable from a completed answer, so the
      // speech is never sent on its own (d44f75e): the candidate submits it
      // with the visible control. Remind them instead of staying silent.
      latest.setFinishHint(true);
      return;
    }
    emitNoAnswer();
  }, [
    emitNoAnswer,
    proctorPausedRef,
    roomActiveRef,
    finishRef,
    isProcessingRef,
    answerBufferRef,
    latestPartialRef,
  ]);

  const armSilenceTimer = useCallback(() => {
    clearSilenceTimer();
    if (proctorPausedRef.current || !roomActiveRef.current) return;
    if (finishRef.current) return;
    if (isProcessingRef.current) return;
    const state = useInterviewSessionStore.getState();
    const question = state.currentQuestion;
    if (!question || question.topic === 'greeting') return;
    if (state.isTTSPlaying || state.isProcessing) return;
    const turnId = question.turnId;
    if (noAnswerSentForTurnRef.current === turnId) return;
    if (submittedTurnIdsRef.current.has(turnId)) return;
    listeningQuestionIdRef.current = turnId;
    // Before first substantive speech: long think timer.
    // After speech but before a final: adaptive END_TURN safety net (6 s, or
    // 9 s when the words so far look unfinished / short); the post-final grace
    // path is the primary Dual-Timer commit.
    const delay = hasSubstantiveSpeechRef.current
      ? resolveEndTurnSilenceMs(
          buildCommitText(
            answerBufferRef.current,
            latestPartialRef.current || state.partialTranscript,
          ),
        )
      : NO_SPEECH_SILENCE_MS;
    const onSilence = () => {
      // "More time to think" hold: defer the decision, never count it.
      const held = thinkHoldRemainingMs(turnId);
      if (held > 0) {
        silenceTimerRef.current = setTimeout(onSilence, held + delay);
        return;
      }
      silenceTimerRef.current = null;
      endpointingPathRef.current = hasSubstantiveSpeechRef.current
        ? 'end_turn_safety'
        : 'no_answer';
      advanceOnListenTimeout();
    };
    silenceTimerRef.current = setTimeout(onSilence, delay);
  }, [
    clearSilenceTimer,
    advanceOnListenTimeout,
    proctorPausedRef,
    roomActiveRef,
    finishRef,
    isProcessingRef,
    noAnswerSentForTurnRef,
    submittedTurnIdsRef,
    hasSubstantiveSpeechRef,
    endpointingPathRef,
    answerBufferRef,
    latestPartialRef,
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
    if (proctorPausedRef.current || !roomActiveRef.current) return;
    if (finishRef.current) return;
    if (isProcessingRef.current) return;
    const state = useInterviewSessionStore.getState();
    const question = state.currentQuestion;
    if (!question || question.topic === 'greeting') return;
    if (state.isTTSPlaying || state.isProcessing) return;
    const turnId = question.turnId;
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
    roomActiveRef,
    finishRef,
    isProcessingRef,
    noAnswerSentForTurnRef,
    submittedTurnIdsRef,
    endpointingPathRef,
  ]);

  /** Does not reset on partials — guarantees progress even with STT hallucinations. */
  const armMaxListenTimer = useCallback(() => {
    clearMaxListenTimer();
    if (proctorPausedRef.current || !roomActiveRef.current) return;
    if (finishRef.current) return;
    if (isProcessingRef.current) return;
    const state = useInterviewSessionStore.getState();
    const question = state.currentQuestion;
    if (!question || question.topic === 'greeting') return;
    if (state.isTTSPlaying || state.isProcessing) return;
    const turnId = question.turnId;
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
    roomActiveRef,
    finishRef,
    isProcessingRef,
    noAnswerSentForTurnRef,
    submittedTurnIdsRef,
    endpointingPathRef,
  ]);

  const armListenTimers = useCallback(() => {
    if (proctorPausedRef.current || !roomActiveRef.current) return;
    armSilenceTimer();
    armMaxListenTimer();
  }, [armSilenceTimer, armMaxListenTimer, proctorPausedRef, roomActiveRef]);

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
