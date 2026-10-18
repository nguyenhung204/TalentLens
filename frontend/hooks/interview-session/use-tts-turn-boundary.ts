'use client';

import { useEffect } from 'react';
import { useInterviewSessionStore } from '@/stores/interview-session-store';
import { isSubstantiveAnswer } from '@/lib/interview/transcript';
import type { InterviewAnswerSubmitRefs } from '../interview-answer/types';
import type { SessionControlRefs, SocketEmit } from './types';

/** Post-TTS echo guard window before STT is trusted again. */
export const POST_TTS_ECHO_GUARD_MS = 1000;

interface UseTtsTurnBoundaryOptions {
  sessionId: string;
  isTTSPlaying: boolean;
  socketEmit: SocketEmit;
  answerRefs: InterviewAnswerSubmitRefs;
  control: SessionControlRefs;
  clearListenTimers: () => void;
  armListenTimers: () => void;
  armPostFinalGrace: () => void;
  endProcessing: () => void;
}

/**
 * When TTS starts: clear timers. When TTS stops and not processing: re-arm listen.
 * Emit tts:playback_finished on every TTS stop so gateway rotates the listening
 * stream onto the *main* question (soft-turn encourage/clarify/redirect/followup/confirm IDs
 * must not become assembly keys). Also finalizes concluding handshake.
 */
export function useTtsTurnBoundary({
  sessionId,
  isTTSPlaying,
  socketEmit,
  answerRefs,
  control,
  clearListenTimers,
  armListenTimers,
  armPostFinalGrace,
  endProcessing,
}: UseTtsTurnBoundaryOptions): void {
  const {
    wasTtsPlayingRef,
    echoGuardUntilRef,
    isConcludingRef,
    closingQuestionIdRef,
    closingStreamStartedRef,
  } = control;
  useEffect(() => {
    if (wasTtsPlayingRef.current && !isTTSPlaying) {
      echoGuardUntilRef.current = Date.now() + POST_TTS_ECHO_GUARD_MS;
      const current = useInterviewSessionStore.getState().currentQuestion;
      const mainId = answerRefs.mainQuestionRef.current?.questionId;
      // Only the goodbye audio may finalize the handshake: residual audio of
      // the previous question that stops after concluding began must still
      // report its own id, or the gateway terminates before the goodbye plays.
      const closingAudioEnded =
        isConcludingRef.current && closingStreamStartedRef.current;
      const qid =
        (closingAudioEnded && closingQuestionIdRef.current) ||
        mainId ||
        current?.questionId ||
        '';
      socketEmit('tts:playback_finished', {
        sessionId,
        questionId: qid || undefined,
        turnId: current?.turnId,
      });
    }
    wasTtsPlayingRef.current = isTTSPlaying;
    if (isTTSPlaying) {
      clearListenTimers();
      endProcessing();
      return;
    }
    if (
      answerRefs.isProcessingRef.current ||
      useInterviewSessionStore.getState().isProcessing
    ) {
      return;
    }
    const question = useInterviewSessionStore.getState().currentQuestion;
    if (!question || question.topic === 'greeting') {
      return;
    }
    if (
      answerRefs.hasSubstantiveSpeechRef.current &&
      isSubstantiveAnswer(answerRefs.answerBufferRef.current)
    ) {
      armPostFinalGrace();
      return;
    }
    armListenTimers();
  }, [
    isTTSPlaying,
    clearListenTimers,
    armListenTimers,
    armPostFinalGrace,
    endProcessing,
    socketEmit,
    sessionId,
    answerRefs,
    wasTtsPlayingRef,
    echoGuardUntilRef,
    isConcludingRef,
    closingQuestionIdRef,
    closingStreamStartedRef,
  ]);
}
