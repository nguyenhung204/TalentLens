'use client';

import { useCallback, useEffect, useRef } from 'react';
import { useInterviewSessionStore } from '@/stores/interview-session-store';
import { emitInterviewSlo } from '@/lib/interview-slo';
import { translate } from '@/lib/i18n';
import type { Locale } from '@/types/i18n';
import { FINISH_NOTICE_MS, FINISH_SETTLE_MS } from '@/lib/interview/timing';
import { buildCommitText, isJunkTranscript } from '@/lib/interview/transcript';
import type { SubmitResult, ReopenReason } from '../interview-answer/types';
import type { InterviewAnswerSubmitRefs } from '../interview-answer/types';
import type { FinishSession, SessionControlRefs } from './types';

/** How a "Finish answer" click ended. Every value has a visible effect. */
export type FinishOutcome =
  /** The answer was posted. */
  | 'submitted'
  /** Nothing usable was heard: the button shows a notice. */
  | 'empty'
  /** A pause / new turn / teardown aborted the click: nothing was posted. */
  | 'cancelled'
  /** The room was not in a state where Finish applies (no-op by design). */
  | 'unavailable'
  /** The POST failed: toast + notice, the candidate can press again. */
  | 'failed';

/** Longest we wait for the gateway to flush a held-back final (ack). */
const FINALIZE_ACK_MS = 1_500;

interface UseFinishAnswerOptions {
  sessionId: string;
  socketEmitWithAck: (event: string, payload: unknown) => Promise<unknown>;
  answerRefs: Pick<
    InterviewAnswerSubmitRefs,
    | 'answerBufferRef'
    | 'latestPartialRef'
    | 'partialPendingRef'
    | 'endpointingPathRef'
  >;
  control: Pick<
    SessionControlRefs,
    'finishRef' | 'roomActiveRef' | 'proctorPausedRef' | 'isConcludingRef'
  >;
  submitAnswerDetailed: (text: string, allowShort?: boolean) => Promise<SubmitResult>;
  reopenCurrentTurn: (reason: ReopenReason) => boolean;
  clearListenTimers: () => void;
  clearPendingCommit: () => void;
  armListenTimers: () => void;
}

function activeInterviewLocale(): Locale {
  if (typeof document === 'undefined') return 'en';
  return document.documentElement.lang?.toLowerCase().startsWith('vi')
    ? 'vi'
    : 'en';
}

function showSendFailedToast() {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(
    new CustomEvent('interview:toast', {
      detail: {
        message: translate(activeInterviewLocale(), 'toast.answerSendFailed'),
        type: 'warning',
      },
    }),
  );
}

/**
 * The "Xong, gửi câu trả lời" button.
 *
 * A click always has a visible effect: it either posts the answer, tells the
 * candidate nothing was heard, reports a failed send, or is cancelled by a
 * pause / new turn. It never posts a ghost partial: when STT is mid-utterance
 * it asks the gateway to release the held-back final (answer:finalize) and
 * waits up to FINISH_SETTLE_MS for it before falling back to the partial.
 */
export function useFinishAnswer({
  sessionId,
  socketEmitWithAck,
  answerRefs,
  control,
  submitAnswerDetailed,
  reopenCurrentTurn,
  clearListenTimers,
  clearPendingCommit,
  armListenTimers,
}: UseFinishAnswerOptions) {
  const { finishRef } = control;
  const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearNoticeTimer = useCallback(() => {
    if (noticeTimerRef.current) {
      clearTimeout(noticeTimerRef.current);
      noticeTimerRef.current = null;
    }
  }, []);

  const showNotice = useCallback(
    (notice: 'nothing_heard' | 'send_failed') => {
      clearNoticeTimer();
      useInterviewSessionStore.getState().setFinishNotice(notice);
      noticeTimerRef.current = setTimeout(() => {
        noticeTimerRef.current = null;
        useInterviewSessionStore.getState().setFinishNotice(null);
      }, FINISH_NOTICE_MS);
    },
    [clearNoticeTimer],
  );

  const aliveRef = useRef(true);

  const cancelFinish = useCallback(
    (opts?: { recoverable?: boolean }) => {
      const session = finishRef.current;
      // The first cause wins: a later socket drop must not turn a pause abort
      // into a recoverable one.
      if (!session || session.cancelled) return;
      session.cancelled = true;
      session.recoverable = opts?.recoverable === true;
      session.wake?.();
    },
    [finishRef],
  );

  const notifyFinishFinal = useCallback(() => {
    const session = finishRef.current;
    if (!session) return;
    session.sawFinal = true;
    session.wake?.();
  }, [finishRef]);

  const submitCurrentAnswer = useCallback(async (): Promise<FinishOutcome> => {
    const state = useInterviewSessionStore.getState();
    const question = state.currentQuestion;
    if (
      finishRef.current ||
      !control.roomActiveRef.current ||
      control.proctorPausedRef.current ||
      control.isConcludingRef.current ||
      state.isConcluding ||
      state.isTTSPlaying ||
      state.isProcessing ||
      !question ||
      question.topic === 'greeting' ||
      question.topic === 'closing'
    ) {
      return 'unavailable';
    }

    const turnId = question.turnId;
    const { answerBufferRef, latestPartialRef, partialPendingRef, endpointingPathRef } =
      answerRefs;
    const clickAt = Date.now();
    const session: FinishSession = {
      turnId,
      clickAt,
      sawFinal: false,
      cancelled: false,
      recoverable: false,
      wake: null,
    };
    finishRef.current = session;
    clearNoticeTimer();
    state.setFinishNotice(null);
    state.setFinishHint(false);
    state.setFinishingAnswer(true);
    clearListenTimers();
    clearPendingCommit();

    const hadPartial = latestPartialRef.current !== '';
    const needWait = hadPartial || partialPendingRef.current;
    const deadline = clickAt + FINISH_SETTLE_MS;

    /** Sleep until `until` (ms epoch), or until woken by a final / cancel. */
    const sleepUntil = (until: number) =>
      new Promise<void>((resolve) => {
        const ms = Math.max(0, until - Date.now());
        const done = () => {
          clearTimeout(timer);
          if (session.wake === done) session.wake = null;
          resolve();
        };
        const timer = setTimeout(done, ms);
        session.wake = done;
      });

    let outcome: FinishOutcome = 'cancelled';
    let settle: 'final' | 'partial_fallback' | 'nothing' | 'not_needed' =
      'not_needed';
    let textLen = 0;
    let rearm = false;

    try {
      // Ask the gateway to release a held-back (coalesced) final first. It
      // emits transcript:final before acking, so a flush is visible as
      // sawFinal by the time the ack resolves.
      const ack = socketEmitWithAck('answer:finalize', { sessionId, turnId }).catch(
        () => undefined,
      );
      await Promise.race([
        ack,
        sleepUntil(needWait ? deadline : clickAt + FINALIZE_ACK_MS),
      ]);

      if (needWait) {
        while (
          !session.sawFinal &&
          !session.cancelled &&
          Date.now() < deadline
        ) {
          await sleepUntil(deadline);
        }
        settle = session.sawFinal ? 'final' : 'partial_fallback';
      } else if (session.sawFinal) {
        settle = 'final';
      }

      const current = useInterviewSessionStore.getState().currentQuestion;
      if (session.cancelled || current?.turnId !== turnId) {
        outcome = 'cancelled';
        if (session.recoverable && current?.turnId === turnId) {
          // The socket dropped while settling: nothing was posted. Tell the
          // candidate and give the turn its silence clock back.
          showNotice('send_failed');
          rearm = true;
        }
        return outcome;
      }

      const buffer = answerBufferRef.current;
      const partial = latestPartialRef.current;
      // A final of this utterance is authoritative; the partial is only the
      // fallback when no final arrived in time.
      let text =
        session.sawFinal && buffer.trim() ? buffer.trim() : buildCommitText(buffer, partial);
      if (isJunkTranscript(text)) text = '';
      textLen = text.length;

      if (!text) {
        settle = 'nothing';
        showNotice('nothing_heard');
        rearm = true;
        outcome = 'empty';
        return outcome;
      }

      endpointingPathRef.current = 'manual';
      // finishRef must be released before the POST: the submit path re-arms
      // listen timers on its own failure branches.
      finishRef.current = null;
      const result = await submitAnswerDetailed(text, true);
      if (result === 'sent') {
        outcome = 'submitted';
      } else if (result === 'paused_race') {
        outcome = 'cancelled';
      } else if (result === 'failed') {
        // The submit path cleared the buffers; give the words back so the next
        // click can send them again.
        answerBufferRef.current = text;
        showSendFailedToast();
        showNotice('send_failed');
        rearm = true;
        outcome = 'failed';
      } else {
        // blocked: the turn is not submittable; give it back to the candidate.
        reopenCurrentTurn('finish');
        answerBufferRef.current = text;
        showNotice('send_failed');
        rearm = true;
        outcome = 'failed';
      }
      return outcome;
    } finally {
      if (finishRef.current === session) finishRef.current = null;
      useInterviewSessionStore.getState().setFinishingAnswer(false);
      if (
        rearm &&
        control.roomActiveRef.current &&
        !control.proctorPausedRef.current &&
        !control.isConcludingRef.current &&
        aliveRef.current &&
        useInterviewSessionStore.getState().currentQuestion?.turnId === turnId
      ) {
        armListenTimers();
      }
      emitInterviewSlo({
        metric: 'finish_click',
        sessionId,
        turnId,
        outcome,
        settle,
        waitedMs: Date.now() - clickAt,
        hadPartial,
        textLen,
        at: Date.now(),
      });
    }
  }, [
    answerRefs,
    armListenTimers,
    clearListenTimers,
    clearNoticeTimer,
    clearPendingCommit,
    control,
    finishRef,
    reopenCurrentTurn,
    sessionId,
    showNotice,
    socketEmitWithAck,
    submitAnswerDetailed,
  ]);

  // Unmount: abort a settling click and drop the notice timer.
  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      cancelFinish();
      clearNoticeTimer();
    };
  }, [cancelFinish, clearNoticeTimer]);

  return { submitCurrentAnswer, cancelFinish, notifyFinishFinal };
}
