import { useInterviewSessionStore } from '@/stores/interview-session-store';
import { emitInterviewSlo } from '@/lib/interview-slo';
import { persistQuestion } from '@/lib/interview/session-question-storage';
import {
  requestExtraThinkTime,
  voiceIntentTurnKind,
} from '@/lib/interview/think-time';
import type { SessionQuestionPayload } from '@/types/ws-events';
import type { SessionQuestion } from '@/types/session';
import type { SessionEventContext, SocketEventHandler } from './types';

/** Turn topics that do not replace the main question (assembly key). */
function isSoftTopic(topic: string | undefined): boolean {
  return (
    topic === 'greeting' ||
    topic === 'encourage' ||
    topic === 'clarify' ||
    topic === 'redirect' ||
    topic === 'follow_up' ||
    topic === 'confirm' ||
    topic === 'acknowledge' ||
    topic === 'meta'
  );
}

/**
 * A closing turn is a goodbye, not a question. Never open a listening window
 * or advance the counter for it — mirror the concluding handshake so a
 * replayed/late closing does not strand the candidate in
 * "Question N / Answer out loud".
 */
function enterClosingTurn(ctx: SessionEventContext, closingId: string): void {
  const { control, answerRefs } = ctx;
  if (!control.isConcludingRef.current) {
    control.closingStreamStartedRef.current = false;
  }
  control.isConcludingRef.current = true;
  // The goodbye's playback_finished must echo this id to finish the handshake.
  if (closingId) control.closingQuestionIdRef.current = closingId;
  ctx.setConcluding(true);
  control.proctorPausedRef.current = true;
  control.suppressTtsRef.current = false;
  ctx.cancelFinish();
  answerRefs.noAnswerSentForTurnRef.current = null;
  answerRefs.lastFinalAtRef.current = null;
  control.listenStartedAtRef.current = null;
  ctx.resetAnswerBuffers();
  ctx.setPartialTranscript('');
  ctx.clearListenTimers();
  ctx.clearPendingCommit();
  ctx.stopRecording();
  ctx.endProcessing();
  ctx.stopPlayback();
  ctx.resumePlayback();
}

/** session:question — store, persist, ACK, then open the listening window. */
export function createQuestionHandler(ctx: SessionEventContext): SocketEventHandler {
  const { sessionId, socketEmit, control, answerRefs } = ctx;
  return (payload: unknown) => {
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
    // A genuinely new turn ends any settling Finish click and its feedback.
    ctx.cancelFinish();
    const store = useInterviewSessionStore.getState();
    store.setFinishHint(false);
    store.setFinishNotice(null);
    ctx.addQuestion(next);
    // The question is in the store, so the UI owns it: ACK unconditionally.
    // Persisting for same-tab reload is best-effort — a full or blocked
    // sessionStorage must not leave the gateway replaying this turn forever.
    // Repeated WebSocket replays send the same ACK safely.
    persistQuestion(sessionId, next);
    socketEmit('session:question_ack', { turnId: next.turnId });

    if (data.topic === 'closing') {
      enterClosingTurn(ctx, data.questionId);
      return;
    }

    const voiceIntent = voiceIntentTurnKind(next.questionId);
    if (!isSoftTopic(data.topic)) {
      answerRefs.mainQuestionRef.current = next;
      answerRefs.silentEncouragedMainTurnRef.current.clear();
    } else if (voiceIntent) {
      // The candidate just asked to hear the question again / for a moment:
      // restart the silence count for this question (the server did too),
      // and pause it for a spoken hold.
      const mainId = answerRefs.mainQuestionRef.current?.questionId;
      if (mainId) answerRefs.silentEncouragedMainTurnRef.current.delete(mainId);
      if (voiceIntent === 'hold') requestExtraThinkTime(next.turnId);
    } else if (data.topic === 'redirect') {
      emitInterviewSlo({
        metric: 'redirect_soft_turn',
        sessionId,
        topic: 'redirect',
        at: Date.now(),
      });
    }
    answerRefs.noAnswerSentForTurnRef.current = null;
    answerRefs.submittedTurnIdsRef.current.delete(next.turnId);
    answerRefs.lastFinalAtRef.current = null;
    answerRefs.lastAnswerSubmissionRef.current = null;
    ctx.clearPersistedSubmission();
    answerRefs.processingRetryUsedRef.current = null;
    control.listenStartedAtRef.current = null;
    ctx.resetAnswerBuffers();
    ctx.setPartialTranscript('');
    ctx.endProcessing();
    ctx.clearListenTimers();
    ctx.clearPendingCommit();

    // Proctor pause wins: never re-arm TTS/mic from late soft-turns after Esc.
    if (control.proctorPausedRef.current) {
      control.suppressTtsRef.current = true;
      ctx.suspendPlayback();
      return;
    }

    // New turn: barge-in over any residual audio from the previous turn, then
    // allow the incoming chunks for this question to play.
    ctx.stopPlayback();
    control.suppressTtsRef.current = false;
    ctx.resumePlayback();

    if (
      !useInterviewSessionStore.getState().isTTSPlaying &&
      next.topic !== 'greeting'
    ) {
      ctx.armListenTimers();
    }
  };
}
