import { submitInterviewAnswer } from '@/features/interviews/api';
import { useInterviewSessionStore } from '@/stores/interview-session-store';
import { translate } from '@/lib/i18n';
import type { Locale } from '@/types/i18n';
import { PROCESSING_SAFETY_MS } from '@/lib/interview/timing';
import type { ReopenReason, TrackedAnswerSubmission } from './types';

interface CreateAnswerProcessingGuardOptions {
  sessionId: string;
  pauseSending: () => void;
  setProcessing: (processing: boolean) => void;
  clearListenTimers: () => void;
  isProctorPaused: () => boolean;
  isProcessing: () => boolean;
  setProcessingState: (processing: boolean) => void;
  /** Re-open the current turn (clears sent / no_answer marks by turnId). */
  reopenCurrentTurn: (reason: ReopenReason) => boolean;
  getLastSubmission: () => TrackedAnswerSubmission | null;
  getRetriedTurnId: () => string | null;
  markTurnRetried: (turnId: string) => void;
}

function activeInterviewLocale(): Locale {
  if (typeof document === 'undefined') return 'en';
  return document.documentElement.lang?.toLowerCase().startsWith('vi')
    ? 'vi'
    : 'en';
}

function showInterviewerSlowToast() {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(
    new CustomEvent('interview:toast', {
      detail: {
        message: translate(activeInterviewLocale(), 'toast.interviewerSlow'),
        type: 'warning',
      },
    }),
  );
}

/**
 * Processing safety policy kept independent from React rendering.
 * The owner supplies all mutable turn state and can keep its refs local.
 */
export function createAnswerProcessingGuard({
  sessionId,
  pauseSending,
  setProcessing,
  clearListenTimers,
  isProctorPaused,
  isProcessing,
  setProcessingState,
  reopenCurrentTurn,
  getLastSubmission,
  getRetriedTurnId,
  markTurnRetried,
}: CreateAnswerProcessingGuardOptions) {
  let processingSafetyTimer: ReturnType<typeof setTimeout> | null = null;

  function clearProcessingSafetyTimer() {
    if (processingSafetyTimer !== null) {
      clearTimeout(processingSafetyTimer);
      processingSafetyTimer = null;
    }
  }

  function failProcessing() {
    setProcessingState(false);
    setProcessing(false);
    if (!isProctorPaused()) showInterviewerSlowToast();
    // Keyed by turnId (it used to be questionId, which never matched the key
    // the submission was marked with, so the Finish button stayed dead).
    reopenCurrentTurn('fail');
  }

  function endProcessing() {
    clearProcessingSafetyTimer();
    setProcessingState(false);
    setProcessing(false);
  }

  function retrySubmitAnswer() {
    const submission = getLastSubmission();
    if (!submission) {
      failProcessing();
      return;
    }
    // Recovery restores durable identity only, never candidate answer text.
    if (!submission.retryable) {
      armProcessingSafety();
      return;
    }
    void submitInterviewAnswer({
      sessionId,
      questionIndex: submission.questionIndex,
      questionId: submission.questionId,
      turnId: submission.turnId,
      submissionId: submission.submissionId,
      questionText: submission.questionText,
      answerText: submission.answerText,
      answerDurationMs: submission.answerDurationMs,
      answerStartMs: submission.answerStartMs,
    }).then(armProcessingSafety, failProcessing);
  }

  function armProcessingSafety() {
    clearProcessingSafetyTimer();
    processingSafetyTimer = setTimeout(() => {
      processingSafetyTimer = null;
      if (!isProcessing()) return;
      if (isProctorPaused()) {
        armProcessingSafety();
        return;
      }
      const submission = getLastSubmission();
      const currentTurnId =
        useInterviewSessionStore.getState().currentQuestion?.turnId ?? null;
      if (
        submission &&
        submission.turnId === currentTurnId &&
        getRetriedTurnId() !== submission.turnId
      ) {
        markTurnRetried(submission.turnId);
        retrySubmitAnswer();
        return;
      }
      failProcessing();
    }, PROCESSING_SAFETY_MS);
  }

  function beginProcessing() {
    setProcessingState(true);
    setProcessing(true);
    clearListenTimers();
    pauseSending();
    armProcessingSafety();
  }

  return {
    beginProcessing,
    endProcessing,
    failProcessing,
    retrySubmitAnswer,
    armProcessingSafety,
    clearProcessingSafetyTimer,
  };
}
