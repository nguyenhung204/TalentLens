import { useInterviewSessionStore } from '@/stores/interview-session-store';
import { emitInterviewSlo } from '@/lib/interview-slo';
import {
  buildCommitText,
  isJunkTranscript,
  isSubstantiveAnswer,
  mergeAnswerSegments,
} from '@/lib/interview/transcript';
import { matchVoiceIntent } from '@/lib/interview/voice-intent';
import type { StreamStatusPayload } from '@/types/ws-events';
import type { SessionEventContext, SocketEventHandler } from './types';

function isCurrentTranscriptTurn(payload: unknown): boolean {
  const eventTurnId = String(
    (payload as { turnId?: unknown })?.turnId ?? '',
  ).trim();
  if (!eventTurnId) return false; // turnId is required after migration
  const currentTurnId = useInterviewSessionStore.getState().currentQuestion?.turnId;
  return eventTurnId === currentTurnId;
}

/** stream:status + transcript:partial/final → draft buffer and listen timers. */
export function createTranscriptHandlers(ctx: SessionEventContext): {
  handleStreamStatus: SocketEventHandler;
  handlePartialTranscript: SocketEventHandler;
  handleFinalTranscript: SocketEventHandler;
} {
  const { sessionId, control, answerRefs } = ctx;
  const {
    isProcessingRef,
    answerBufferRef,
    latestPartialRef,
    hasSubstantiveSpeechRef,
    partialPendingRef,
    lastFinalAtRef,
  } = answerRefs;

  const handleStreamStatus = (payload: unknown) => {
    const status = (payload as StreamStatusPayload | null)?.status;
    if (status === 'checking_microphone') {
      // Audio packet silence is ambiguous: the candidate may be thinking or
      // the browser recorder may need attention. Do not turn it into another
      // `session:no_answer` and accidentally close a still-recoverable turn.
      ctx.clearListenTimers();
      ctx.clearPendingCommit();
      return;
    }
    if (
      status === 'connected' &&
      !control.proctorPausedRef.current &&
      !control.isConcludingRef.current &&
      !isProcessingRef.current &&
      !useInterviewSessionStore.getState().isTTSPlaying
    ) {
      ctx.armListenTimers();
    }
  };

  const handlePartialTranscript = (payload: unknown) => {
    if (!isCurrentTranscriptTurn(payload)) {
      console.info('[interview] transcript:partial ignored (stale turn)', {
        eventTurnId: (payload as { turnId?: string })?.turnId,
      });
      return;
    }
    if (isProcessingRef.current) return;
    const state = useInterviewSessionStore.getState();
    if (state.isTTSPlaying || state.isProcessing) return;
    if (Date.now() < control.echoGuardUntilRef.current) return;

    const data = payload as { text: string };
    const text = (data.text || '').trim();
    // STT is mid-utterance, even when the junk filter drops this partial: the
    // Finish button must still wait for the final instead of posting nothing
    // (or, worse, a hallucinated partial).
    if (text) partialPendingRef.current = true;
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
    if (control.listenStartedAtRef.current == null) {
      control.listenStartedAtRef.current = Date.now();
    }
    latestPartialRef.current = text;
    if (state.finishHint) state.setFinishHint(false);
    ctx.syncDraftTranscript();
    const draft = buildCommitText(answerBufferRef.current, text);
    if (isSubstantiveAnswer(text) || isSubstantiveAnswer(draft)) {
      hasSubstantiveSpeechRef.current = true;
      ctx.clearPendingCommit();
      // New speech during grace → cancel commit, keep listening.
      ctx.armSilenceTimer();
    }
  };

  const handleFinalTranscript = (payload: unknown) => {
    if (!isCurrentTranscriptTurn(payload)) {
      console.info('[interview] transcript:final ignored (stale turn)', {
        eventTurnId: (payload as { turnId?: string })?.turnId,
      });
      return;
    }
    if (isProcessingRef.current) {
      console.info('[interview] transcript:final ignored (processing)', {
        length: String((payload as { text?: string })?.text ?? '').length,
      });
      return;
    }
    const state = useInterviewSessionStore.getState();
    if (state.isTTSPlaying || state.isProcessing) {
      console.info('[interview] transcript:final ignored (tts/processing gate)', {
        isTTSPlaying: state.isTTSPlaying,
        isProcessing: state.isProcessing,
        length: String((payload as { text?: string })?.text ?? '').length,
      });
      return;
    }
    if (Date.now() < control.echoGuardUntilRef.current) {
      console.info('[interview] transcript:final ignored (echo guard)', {
        length: String((payload as { text?: string })?.text ?? '').length,
      });
      return;
    }

    const data = payload as { text: string };
    const text = (data.text || '').trim();
    // A final closes the utterance the pending partial belonged to.
    partialPendingRef.current = false;
    if (!text || isJunkTranscript(text)) {
      if (text) {
        emitInterviewSlo({
          metric: 'junk_filtered',
          sessionId,
          textPreview: text.slice(0, 80),
          at: Date.now(),
        });
      }
      // STT is done with that utterance; a settling Finish click need not wait.
      ctx.notifyFinishFinal();
      return;
    }
    if (control.listenStartedAtRef.current == null) {
      control.listenStartedAtRef.current = Date.now();
    }

    latestPartialRef.current = '';
    // Spoken "nhắc lại câu hỏi" / "let me think": hand the turn to the
    // workflow at once (it replays the question or holds), keeping any answer
    // spoken before the request in the submitted text.
    const merged = mergeAnswerSegments(answerBufferRef.current, text);
    if (ctx.submitVoiceIntent && matchVoiceIntent(merged).intent) {
      ctx.cancelFinish();
      ctx.clearPendingCommit();
      ctx.clearListenTimers();
      answerBufferRef.current = merged;
      lastFinalAtRef.current = Date.now();
      ctx.submitVoiceIntent(merged);
      return;
    }
    if (isSubstantiveAnswer(text)) {
      ctx.clearPendingCommit();
      answerBufferRef.current = mergeAnswerSegments(answerBufferRef.current, text);
      hasSubstantiveSpeechRef.current = true;
      lastFinalAtRef.current = Date.now();
      ctx.syncDraftTranscript();
      ctx.notifyFinishFinal();
      // Server already waited trailing_silence. Only arm short client grace.
      ctx.armPostFinalGrace();
      return;
    }
    // Short, non-junk final: it is what the candidate said, so keep it in the
    // buffer (the Finish button submits it; a longer answer that follows
    // merges with it). It is not an answer on its own: no grace timer, no
    // "substantive speech" flag, nothing is committed.
    answerBufferRef.current = mergeAnswerSegments(answerBufferRef.current, text);
    ctx.syncDraftTranscript();
    ctx.notifyFinishFinal();
  };

  return { handleStreamStatus, handlePartialTranscript, handleFinalTranscript };
}
