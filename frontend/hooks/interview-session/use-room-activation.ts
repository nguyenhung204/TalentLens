'use client';

import { useCallback, useEffect, useRef } from 'react';
import { useInterviewSessionStore } from '@/stores/interview-session-store';
import {
  RESUME_READY_MAX_ATTEMPTS,
  RESUME_READY_RETRY_MS,
} from '@/lib/interview/timing';
import type { InterviewAnswerSubmitRefs, ReopenReason } from '../interview-answer/types';
import type { SessionControlRefs } from './types';

interface UseRoomActivationOptions {
  sessionId: string;
  /** The room gate (`roomGate === 'active'`). */
  autoStartMic: boolean;
  socketEmitWithAck: (event: string, payload: unknown) => Promise<unknown>;
  answerRefs: Pick<InterviewAnswerSubmitRefs, 'isProcessingRef' | 'lastAnswerSubmissionRef'>;
  control: Pick<
    SessionControlRefs,
    | 'roomActiveRef'
    | 'pausedSinceActiveRef'
    | 'proctorPausedRef'
    | 'suppressTtsRef'
    | 'isConcludingRef'
  >;
  reopenCurrentTurn: (reason: ReopenReason) => boolean;
  resumePlayback: () => void;
  cancelFinish: () => void;
  clearListenTimers: () => void;
}

interface PendingResumeReady {
  turnId: string | null;
  attempts: number;
  acked: boolean;
  timer: ReturnType<typeof setTimeout> | null;
}

/**
 * Room activation: the only place that lowers the proctor pause latch and
 * reopens the listening window. `autoStartMic` is the room gate (active).
 *  - active -> inactive: mark a pause cycle, close the window, drop a
 *    settling Finish click.
 *  - inactive -> active after a pause cycle: un-pause audio, reopen the
 *    current turn (keyed by turnId) and send `session:resume_ready`.
 *
 * `session:resume_ready` tells the gateway the room is listening again so it
 * re-asks the pending question. It is acked and retried
 * (RESUME_READY_MAX_ATTEMPTS, RESUME_READY_RETRY_MS apart) until the ack
 * arrives. Returns `onSocketJoined`: a (re)join while the room is active and
 * the message is still unacked sends it again with a fresh attempt budget,
 * even when the initial attempts were used up while the socket was down.
 */
export function useRoomActivation({
  sessionId,
  autoStartMic,
  socketEmitWithAck,
  answerRefs,
  control,
  reopenCurrentTurn,
  resumePlayback,
  cancelFinish,
  clearListenTimers,
}: UseRoomActivationOptions) {
  const {
    roomActiveRef,
    pausedSinceActiveRef,
    proctorPausedRef,
    suppressTtsRef,
    isConcludingRef,
  } = control;
  const pendingRef = useRef<PendingResumeReady | null>(null);
  /** Previous `autoStartMic`: the activation edge, not a dependency identity. */
  const prevActiveRef = useRef(false);

  const clearResumeReady = useCallback(() => {
    const pending = pendingRef.current;
    if (pending?.timer) clearTimeout(pending.timer);
    pendingRef.current = null;
  }, []);

  const sendAttempt = useCallback(() => {
    const pending = pendingRef.current;
    if (!pending || pending.acked) return;
    if (pending.timer) {
      clearTimeout(pending.timer);
      pending.timer = null;
    }
    if (pending.attempts >= RESUME_READY_MAX_ATTEMPTS) return;
    pending.attempts += 1;
    const awaiting =
      answerRefs.isProcessingRef.current &&
      answerRefs.lastAnswerSubmissionRef.current?.turnId === pending.turnId;
    pending.timer = setTimeout(() => {
      pending.timer = null;
      sendAttempt();
    }, RESUME_READY_RETRY_MS);
    void socketEmitWithAck('session:resume_ready', {
      sessionId,
      turnId: pending.turnId,
      awaitingResponse: awaiting,
    })
      .then((ack) => {
        if (pendingRef.current !== pending) return;
        if (
          typeof ack === 'object' &&
          ack !== null &&
          (ack as { acknowledged?: unknown }).acknowledged === false
        ) {
          return;
        }
        pending.acked = true;
        if (pending.timer) clearTimeout(pending.timer);
        pending.timer = null;
      })
      .catch(() => undefined);
  }, [answerRefs, sessionId, socketEmitWithAck]);

  const onSocketJoined = useCallback(() => {
    const pending = pendingRef.current;
    if (!pending || pending.acked || !roomActiveRef.current) return;
    pending.attempts = 0;
    sendAttempt();
  }, [roomActiveRef, sendAttempt]);

  useEffect(() => clearResumeReady, [clearResumeReady]);

  useEffect(() => {
    const wasActive = prevActiveRef.current;
    prevActiveRef.current = autoStartMic;
    if (!autoStartMic) {
      if (roomActiveRef.current) pausedSinceActiveRef.current = true;
      roomActiveRef.current = false;
      cancelFinish();
      clearListenTimers();
      return;
    }
    roomActiveRef.current = true;
    // Only the inactive -> active edge reopens; a dependency changing identity
    // while the room stays active must never reset the buffers mid-answer.
    if (wasActive || !pausedSinceActiveRef.current) return;
    pausedSinceActiveRef.current = false;
    if (useInterviewSessionStore.getState().isConcluding || isConcludingRef.current) {
      return;
    }
    proctorPausedRef.current = false;
    suppressTtsRef.current = false;
    resumePlayback();
    const question = useInterviewSessionStore.getState().currentQuestion;
    reopenCurrentTurn('resume');
    // Sent for every turn kind (greeting included) and even before a question
    // is known (page reload): the gateway re-asks whatever is pending.
    clearResumeReady();
    pendingRef.current = {
      turnId: question?.turnId ?? null,
      attempts: 0,
      acked: false,
      timer: null,
    };
    sendAttempt();
  }, [
    autoStartMic,
    cancelFinish,
    clearListenTimers,
    clearResumeReady,
    isConcludingRef,
    pausedSinceActiveRef,
    proctorPausedRef,
    reopenCurrentTurn,
    resumePlayback,
    roomActiveRef,
    sendAttempt,
    suppressTtsRef,
  ]);

  return { onSocketJoined };
}
