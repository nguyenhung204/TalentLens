import type { MutableRefObject } from 'react';
import { submitInterviewAnswer } from '@/features/interviews/api';
import { useInterviewSessionStore } from '@/stores/interview-session-store';
import {
  END_TURN_SILENCE_MS,
  MAX_NO_ANSWER_PER_QUESTION,
} from '@/lib/interview/timing';
import { isSubstantiveAnswer } from '@/lib/interview/transcript';
import { SERVER_TRAILING_SILENCE_MS, emitInterviewSlo } from '@/lib/interview-slo';
import type { SessionQuestion } from '@/types/session';
import { createAnswerSubmissionId, persistAnswerSubmission } from './submission-storage';
import {
  answerStartMsForTurn,
  type AnswerStartMark,
  type EndpointingPath,
  type SubmitResult,
  type TrackedAnswerSubmission,
} from './types';

interface NoAnswerActionOptions {
  sessionId: string;
  socketEmit: (event: string, ...args: unknown[]) => void;
  beginProcessing: () => void;
  resetAnswerBuffers: () => void;
  setPartialTranscript: (transcript: string) => void;
  armListenTimersRef: MutableRefObject<() => void>;
  proctorPausedRef: MutableRefObject<boolean>;
  isProcessingRef: MutableRefObject<boolean>;
  submittedTurnIdsRef: MutableRefObject<Set<string>>;
  noAnswerSentForTurnRef: MutableRefObject<string | null>;
  mainQuestionRef: MutableRefObject<SessionQuestion | null>;
  silentEncouragedMainTurnRef: MutableRefObject<Map<string, number>>;
  endpointingPathRef: MutableRefObject<EndpointingPath>;
}

/** Emit a tiered no-answer event without allowing duplicate soft turns. */
export function emitNoAnswerForTurn({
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
}: NoAnswerActionOptions): void {
  if (proctorPausedRef.current || isProcessingRef.current) return;
  const state = useInterviewSessionStore.getState();
  if (state.isTTSPlaying) return;
  const question = state.currentQuestion;
  if (!question || question.topic === 'greeting') return;

  const mainQuestion = mainQuestionRef.current ?? question;
  const mainTurnId = mainQuestion.questionId;
  const priorNoAnswers =
    silentEncouragedMainTurnRef.current.get(mainTurnId) ?? 0;
  if (priorNoAnswers >= MAX_NO_ANSWER_PER_QUESTION) {
    armListenTimersRef.current();
    return;
  }

  const turnId = question.turnId;
  if (submittedTurnIdsRef.current.has(turnId)) return;
  if (noAnswerSentForTurnRef.current === turnId) return;

  noAnswerSentForTurnRef.current = turnId;
  silentEncouragedMainTurnRef.current.set(mainTurnId, priorNoAnswers + 1);
  endpointingPathRef.current = 'no_answer';
  beginProcessing();
  resetAnswerBuffers();
  setPartialTranscript('');
  socketEmit('session:no_answer', {
    questionId: mainQuestion.questionId,
    turnId,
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
      mainQuestionId: mainQuestion.questionId,
    });
  }
}

interface SubmitTranscriptActionOptions {
  sessionId: string;
  answerText: string;
  beginProcessing: () => void;
  endProcessing: () => void;
  addFinalTranscript: (transcript: string) => void;
  resetAnswerBuffers: () => void;
  setPartialTranscript: (transcript: string) => void;
  armListenTimersRef: MutableRefObject<() => void>;
  proctorPausedRef: MutableRefObject<boolean>;
  listenStartedAtRef: MutableRefObject<number | null>;
  /** Recording-clock ms when the mic opened for a turn (PiP answer anchor). */
  answerStartRef?: MutableRefObject<AnswerStartMark | null>;
  isProcessingRef: MutableRefObject<boolean>;
  submittedTurnIdsRef: MutableRefObject<Set<string>>;
  noAnswerSentForTurnRef: MutableRefObject<string | null>;
  mainQuestionRef: MutableRefObject<SessionQuestion | null>;
  lastFinalAtRef: MutableRefObject<number | null>;
  endpointingPathRef: MutableRefObject<EndpointingPath>;
  postStartedAtRef: MutableRefObject<number | null>;
  postQuestionIdRef: MutableRefObject<string | null>;
  firstTtsLoggedForPostRef: MutableRefObject<boolean>;
  lastAnswerSubmissionRef: MutableRefObject<TrackedAnswerSubmission | null>;
  processingRetryUsedRef: MutableRefObject<string | null>;
  /** Mirrors the room gate; a 400 while inactive is a pause race, not an error. */
  roomActiveRef?: MutableRefObject<boolean>;
  /** Spoken repeat / hold request or the Finish button: short text is allowed. */
  allowShort?: boolean;
}

/** Validate, persist identity, and POST a substantive candidate answer. */
export async function submitTranscriptForTurn({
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
  roomActiveRef,
  allowShort = false,
}: SubmitTranscriptActionOptions): Promise<SubmitResult> {
  if (proctorPausedRef.current || isProcessingRef.current) return 'blocked';
  const trimmed = answerText.trim();
  if (allowShort ? !trimmed : !isSubstantiveAnswer(trimmed)) return 'blocked';

  const state = useInterviewSessionStore.getState();
  if (state.isTTSPlaying) return 'blocked';
  const uiQuestion = state.currentQuestion;
  if (!uiQuestion || uiQuestion.topic === 'greeting') return 'blocked';

  const mainQuestion = mainQuestionRef.current ?? uiQuestion;
  const turnId = uiQuestion.turnId;
  if (noAnswerSentForTurnRef.current === turnId) return 'blocked';
  if (submittedTurnIdsRef.current.has(turnId)) return 'blocked';

  submittedTurnIdsRef.current.add(turnId);
  const startedAt = listenStartedAtRef.current;
  const answerDurationMs =
    startedAt == null
      ? 0
      : Math.min(120_000, Math.max(0, Date.now() - startedAt));
  listenStartedAtRef.current = null;
  const answerStartMs = answerStartMsForTurn(answerStartRef?.current, turnId);

  const submissionId = createAnswerSubmissionId();
  lastAnswerSubmissionRef.current = {
    submissionId,
    turnId,
    questionId: mainQuestion.questionId,
    questionIndex: state.currentQuestionIndex,
    questionText: mainQuestion.questionText,
    answerText: trimmed,
    answerDurationMs,
    answerStartMs,
    retryable: true,
  };
  persistAnswerSubmission(sessionId, {
    submissionId,
    turnId,
    questionId: mainQuestion.questionId,
    questionIndex: state.currentQuestionIndex,
    questionText: mainQuestion.questionText,
    answerDurationMs,
  });
  processingRetryUsedRef.current = null;

  const postedAt = Date.now();
  const finalAt = lastFinalAtRef.current;
  const finalToPostMs = finalAt == null ? null : Math.max(0, postedAt - finalAt);
  emitInterviewSlo({
    metric: 'endpointing',
    sessionId,
    questionId: turnId,
    path: endpointingPathRef.current,
    finalToPostMs,
    estimatedEosToPostMs:
      finalToPostMs == null ? null : SERVER_TRAILING_SILENCE_MS + finalToPostMs,
    targetEosToPostMs: END_TURN_SILENCE_MS,
    at: postedAt,
  });
  postStartedAtRef.current = postedAt;
  postQuestionIdRef.current = turnId;
  firstTtsLoggedForPostRef.current = false;
  state.setFinishHint(false);
  beginProcessing();
  addFinalTranscript(
    trimmed.length > 2000 ? `${trimmed.slice(0, 2000)}…` : trimmed,
  );
  resetAnswerBuffers();
  setPartialTranscript(
    trimmed.length > 280 ? `…${trimmed.slice(-280)}` : trimmed,
  );

  try {
    await submitInterviewAnswer({
      sessionId,
      questionIndex: state.currentQuestionIndex,
      questionId: mainQuestion.questionId,
      turnId,
      submissionId,
      questionText: mainQuestion.questionText,
      answerText: trimmed,
      answerDurationMs,
      answerStartMs,
    });
    return 'sent';
  } catch (error) {
    submittedTurnIdsRef.current.delete(turnId);
    endProcessing();
    if (!useInterviewSessionStore.getState().isTTSPlaying) {
      armListenTimersRef.current();
    }
    // The gateway answers 400 once the session is paused. If the pause event
    // has not reached us yet, the room is still "active" for a moment; either
    // way the turn is reopened on resume, so this must not look like an error.
    const status = (error as { status?: unknown } | null)?.status;
    const pauseRace =
      status === 400 &&
      (proctorPausedRef.current || roomActiveRef?.current === false);
    return pauseRace ? 'paused_race' : 'failed';
  }
}
