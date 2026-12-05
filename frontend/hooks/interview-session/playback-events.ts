import { emitInterviewSlo } from '@/lib/interview-slo';
import type {
  SessionTurnProcessedPayload,
  TtsStreamPayload,
} from '@/types/ws-events';
import type { SessionEventContext, SocketEventHandler } from './types';

/** SLO target: answer POST → first audible TTS chunk. */
const POST_TO_FIRST_TTS_TARGET_MS = 3_500;

/** audio:response / tts:stream → TTS player; processing receipts → safety timer. */
export function createPlaybackHandlers(ctx: SessionEventContext): {
  handleAudioResponse: SocketEventHandler;
  handleTtsStream: SocketEventHandler;
  handleSessionProcessing: SocketEventHandler;
  handleTurnProcessed: SocketEventHandler;
} {
  const { sessionId, control, answerRefs } = ctx;
  const {
    isProcessingRef,
    lastAnswerSubmissionRef,
    postStartedAtRef,
    postQuestionIdRef,
    firstTtsLoggedForPostRef,
    armProcessingSafetyRef,
  } = answerRefs;

  const handleAudioResponse = (payload: unknown) => {
    if (control.suppressTtsRef.current) {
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
        targetMaxMs: POST_TO_FIRST_TTS_TARGET_MS,
        at: Date.now(),
      });
    }
    ctx.endProcessing();
    ctx.enqueueChunk(payload as ArrayBuffer);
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
      control.activeTtsStreamIdRef.current = streamId;
      if (control.isConcludingRef.current) {
        control.closingStreamStartedRef.current = true;
      }
      ctx.beginStream();
      return;
    }
    if (
      data.status === 'ended' &&
      control.activeTtsStreamIdRef.current === streamId
    ) {
      control.activeTtsStreamIdRef.current = null;
      ctx.markStreamEnded();
    }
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
    if (data.status === 'accepted' && data.appliedAction === 'wait') {
      // The workflow decided to say nothing: no question follows, so the turn
      // would stay "thinking" until the 45 s safety. Give it back at once.
      ctx.clearPersistedSubmission();
      lastAnswerSubmissionRef.current = null;
      ctx.endProcessing();
      ctx.reopenCurrentTurn('wait');
      return;
    }
    if (data.status === 'accepted' || data.status === 'duplicate') {
      if (isProcessingRef.current) armProcessingSafetyRef.current();
      return;
    }
    if (data.status === 'STALE_TURN' || data.status === 'failed') {
      ctx.clearPersistedSubmission();
      lastAnswerSubmissionRef.current = null;
      ctx.failProcessing();
    }
  };

  return {
    handleAudioResponse,
    handleTtsStream,
    handleSessionProcessing,
    handleTurnProcessed,
  };
}
