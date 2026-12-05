'use client';

import { useEffect, useRef } from 'react';
import { createQuestionHandler } from './question-events';
import { createLifecycleHandlers } from './lifecycle-events';
import { createTranscriptHandlers } from './transcript-events';
import { createPlaybackHandlers } from './playback-events';
import type { SessionEventContext, SocketListen } from './types';

/** What the room needs to know when the server pauses the session itself. */
export interface ServerInterruptPayload {
  forfeited?: boolean;
  attemptsRemaining?: number;
  reasons?: string[];
}

interface UseSessionSocketEventsOptions extends SessionEventContext {
  socketOn: SocketListen;
  socketOff: SocketListen;
  clearProcessingSafetyTimer: () => void;
  /**
   * Called after the interrupt is applied to audio/turn state. The server can
   * pause on its own (idle watchdog), so the room must follow, not only react
   * to its own proctor guard.
   */
  onServerInterrupt?: (payload: ServerInterruptPayload) => void;
}

/**
 * Socket event wiring for the live interview: binds every gateway event to
 * its handler and unbinds on rebind/unmount. Handler bodies live in the
 * single-responsibility factories next to this file.
 */
export function useSessionSocketEvents({
  socketOn,
  socketOff,
  clearProcessingSafetyTimer,
  sessionId,
  socketEmit,
  stopRecording,
  answerRefs,
  control,
  addQuestion,
  setPartialTranscript,
  completeSession,
  failSession,
  setConcluding,
  enqueueChunk,
  beginStream,
  markStreamEnded,
  stopPlayback,
  suspendPlayback,
  resumePlayback,
  clearPersistedSubmission,
  endProcessing,
  failProcessing,
  resetAnswerBuffers,
  syncDraftTranscript,
  submitVoiceIntent,
  armListenTimers,
  armSilenceTimer,
  armPostFinalGrace,
  clearListenTimers,
  clearPendingCommit,
  cancelFinish,
  notifyFinishFinal,
  isFinishing,
  reopenCurrentTurn,
  onServerInterrupt,
}: UseSessionSocketEventsOptions): void {
  const onServerInterruptRef = useRef(onServerInterrupt);
  useEffect(() => {
    onServerInterruptRef.current = onServerInterrupt;
  }, [onServerInterrupt]);

  useEffect(() => {
    const ctx: SessionEventContext = {
      sessionId,
      socketEmit,
      stopRecording,
      answerRefs,
      control,
      addQuestion,
      setPartialTranscript,
      completeSession,
      failSession,
      setConcluding,
      enqueueChunk,
      beginStream,
      markStreamEnded,
      stopPlayback,
      suspendPlayback,
      resumePlayback,
      clearPersistedSubmission,
      endProcessing,
      failProcessing,
      resetAnswerBuffers,
      syncDraftTranscript,
      submitVoiceIntent,
      armListenTimers,
      armSilenceTimer,
      armPostFinalGrace,
      clearListenTimers,
      clearPendingCommit,
      cancelFinish,
      notifyFinishFinal,
      isFinishing,
      reopenCurrentTurn,
    };
    const handleQuestion = createQuestionHandler(ctx);
    const {
      handleSessionInterrupted,
      handleSessionResumed,
      handleSessionConcluding,
      handleSessionTerminated,
      handleSessionComplete,
    } = createLifecycleHandlers(ctx);
    const { handleStreamStatus, handlePartialTranscript, handleFinalTranscript } =
      createTranscriptHandlers(ctx);
    const {
      handleAudioResponse,
      handleTtsStream,
      handleSessionProcessing,
      handleTurnProcessed,
    } = createPlaybackHandlers(ctx);

    socketOn('session:question', handleQuestion);
    const handleInterruptedAndNotify = (payload: unknown) => {
      handleSessionInterrupted(payload);
      onServerInterruptRef.current?.((payload ?? {}) as ServerInterruptPayload);
    };
    socketOn('session:interrupted', handleInterruptedAndNotify);
    socketOn('session:resumed', handleSessionResumed);
    socketOn('session:concluding', handleSessionConcluding);
    socketOn('session:terminated', handleSessionTerminated);
    socketOn('session:processing', handleSessionProcessing);
    socketOn('session:turn_processed', handleTurnProcessed);
    socketOn('stream:status', handleStreamStatus);
    socketOn('transcript:partial', handlePartialTranscript);
    socketOn('transcript:final', handleFinalTranscript);
    socketOn('audio:response', handleAudioResponse);
    socketOn('tts:stream', handleTtsStream);
    socketOn('session:complete', handleSessionComplete);

    return () => {
      socketOff('session:question', handleQuestion);
      socketOff('session:interrupted', handleInterruptedAndNotify);
      socketOff('session:resumed', handleSessionResumed);
      socketOff('session:concluding', handleSessionConcluding);
      socketOff('session:terminated', handleSessionTerminated);
      socketOff('session:processing', handleSessionProcessing);
      socketOff('session:turn_processed', handleTurnProcessed);
      socketOff('stream:status', handleStreamStatus);
      socketOff('transcript:partial', handlePartialTranscript);
      socketOff('transcript:final', handleFinalTranscript);
      socketOff('audio:response', handleAudioResponse);
      socketOff('tts:stream', handleTtsStream);
      socketOff('session:complete', handleSessionComplete);
      // Do NOT clearListenTimers here — this effect rebinds when handler
      // identities change; wiping Dual-Timer mid-grace caused the AI freeze
      // after transcript:final (no POST / RouteNextTurn).
      clearProcessingSafetyTimer();
      clearPendingCommit();
    };
  }, [
    socketOn,
    socketOff,
    socketEmit,
    sessionId,
    addQuestion,
    setPartialTranscript,
    enqueueChunk,
    beginStream,
    markStreamEnded,
    stopPlayback,
    suspendPlayback,
    resumePlayback,
    completeSession,
    failSession,
    setConcluding,
    stopRecording,
    clearProcessingSafetyTimer,
    clearPersistedSubmission,
    armListenTimers,
    armSilenceTimer,
    armPostFinalGrace,
    endProcessing,
    failProcessing,
    resetAnswerBuffers,
    syncDraftTranscript,
    submitVoiceIntent,
    clearPendingCommit,
    clearListenTimers,
    cancelFinish,
    notifyFinishFinal,
    isFinishing,
    reopenCurrentTurn,
    answerRefs,
    control,
  ]);
}
