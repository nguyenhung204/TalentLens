import type { SessionConcludingPayload } from '@/types/ws-events';
import type { SessionEventContext, SocketEventHandler } from './types';

/** Proctor / concluding / terminated lifecycle handlers. */
export function createLifecycleHandlers(ctx: SessionEventContext): {
  handleSessionInterrupted: SocketEventHandler;
  handleSessionResumed: SocketEventHandler;
  handleSessionConcluding: SocketEventHandler;
  handleSessionTerminated: SocketEventHandler;
  handleSessionComplete: SocketEventHandler;
} {
  const { control, answerRefs } = ctx;

  const handleSessionInterrupted = () => {
    control.proctorPausedRef.current = true;
    control.suppressTtsRef.current = true;
    // The next activation of the room must reopen the turn and ask the
    // gateway to re-ask (session:resume_ready).
    control.pausedSinceActiveRef.current = true;
    ctx.cancelFinish();
    ctx.clearListenTimers();
    ctx.clearPendingCommit();
    answerRefs.latestPartialRef.current = '';
    ctx.setPartialTranscript('');
    ctx.resetAnswerBuffers();
    // Processing is deliberately NOT ended: an answer that was already sent is
    // still being worked on server-side. Ending it here made the room show the
    // Finish button for an already-sent turn after resume (a dead button). The
    // processing safety timer defers while paused and bounds it afterwards.
    ctx.suspendPlayback();
  };

  const handleSessionResumed = () => {
    control.isConcludingRef.current = false;
    control.closingQuestionIdRef.current = null;
    control.closingStreamStartedRef.current = false;
    // The server accepted the resume, but the room may still be behind the
    // share picker / fullscreen gate. Un-pausing audio and reopening the turn
    // is the room activation's job (useInterviewSession), never this event's.
    control.pausedSinceActiveRef.current = true;
    answerRefs.latestPartialRef.current = '';
    ctx.setPartialTranscript('');
    // Clear the "already encouraged" gate so that if the session was paused
    // while a no-answer encourage sub-turn was pending, the silence timer can
    // fire again after resume and eventually advance to the next question.
    answerRefs.silentEncouragedMainTurnRef.current.clear();
  };

  const handleSessionConcluding = (payload: unknown) => {
    const closingId = (payload as Partial<SessionConcludingPayload> | null)
      ?.questionId;
    const nextClosingId =
      typeof closingId === 'string' && closingId ? closingId : null;
    // A replayed concluding (or one following a closing session:question)
    // must not forget that the goodbye stream already started.
    if (!control.isConcludingRef.current) {
      control.closingStreamStartedRef.current = false;
    }
    control.isConcludingRef.current = true;
    control.closingQuestionIdRef.current =
      nextClosingId ?? control.closingQuestionIdRef.current;
    ctx.setConcluding(true);
    control.proctorPausedRef.current = true;
    control.suppressTtsRef.current = false;
    ctx.cancelFinish();
    ctx.clearListenTimers();
    ctx.clearPendingCommit();
    ctx.stopRecording();
    ctx.endProcessing();
    ctx.resumePlayback();
  };

  const handleSessionTerminated = (payload: unknown) => {
    control.isConcludingRef.current = false;
    control.closingQuestionIdRef.current = null;
    control.closingStreamStartedRef.current = false;
    ctx.setConcluding(false);
    ctx.cancelFinish();
    ctx.clearListenTimers();
    ctx.clearPendingCommit();
    ctx.endProcessing();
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
      ctx.completeSession();
      return;
    }
    ctx.failSession('system');
  };

  const handleSessionComplete = () => {
    ctx.cancelFinish();
    ctx.clearListenTimers();
    ctx.endProcessing();
    ctx.completeSession();
  };

  return {
    handleSessionInterrupted,
    handleSessionResumed,
    handleSessionConcluding,
    handleSessionTerminated,
    handleSessionComplete,
  };
}
