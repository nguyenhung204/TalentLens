'use client';

import { useEffect, useRef } from 'react';
import { useInterviewSessionStore } from '@/stores/interview-session-store';

/** No input for this long and the room disconnects (product rule: 3 minutes). */
export const IDLE_DISCONNECT_MS = 3 * 60_000;
const CHECK_EVERY_MS = 5_000;
/** pointermove fires constantly; one bump per second is plenty. */
const MOVE_THROTTLE_MS = 1_000;

const INPUT_EVENTS = ['pointerdown', 'keydown', 'wheel', 'touchstart'] as const;

/** A person at the keyboard is reported to the server at most this often. */
const INPUT_REPORT_EVERY_MS = 15_000;

interface UseIdleDisconnectOptions {
  /** Only while the interview is live (not paused / starting / ended). */
  enabled: boolean;
  onIdle: () => void;
  /**
   * Mouse / keyboard / touch happened (throttled). The server only hears
   * speech on its own, so without this its idle watchdog would disagree with
   * this timer and pause someone who is plainly there.
   */
  onInput?: () => void;
  idleMs?: number;
}

/**
 * Detects "nobody is there". Input is anything a person does: mouse, keyboard,
 * touch, or speech (STT partial / final transcript). Anything the AI does does
 * NOT count: with a silent candidate the interview keeps talking on its own
 * (encouragement every ~20s, next question after ~100s), so an AI turn that
 * restarted the clock would mean the rule never fires. Fires once per live
 * stretch; re-enabling re-arms it.
 */
export function useIdleDisconnect({
  enabled,
  onIdle,
  onInput,
  idleMs = IDLE_DISCONNECT_MS,
}: UseIdleDisconnectOptions) {
  // Real timestamps are written in effects; render stays pure.
  const lastInputRef = useRef(0);
  const lastMoveRef = useRef(0);
  const onIdleRef = useRef(onIdle);
  const onInputRef = useRef(onInput);
  const lastReportRef = useRef(0);

  useEffect(() => {
    onIdleRef.current = onIdle;
    onInputRef.current = onInput;
  }, [onIdle, onInput]);

  useEffect(() => {
    if (!enabled) return;
    lastInputRef.current = Date.now();
    const reportInput = (now: number) => {
      if (now - lastReportRef.current < INPUT_REPORT_EVERY_MS) return;
      lastReportRef.current = now;
      onInputRef.current?.();
    };
    const bump = () => {
      lastInputRef.current = Date.now();
    };
    const bumpFromUser = () => {
      const now = Date.now();
      lastInputRef.current = now;
      reportInput(now);
    };
    const onMove = () => {
      const now = Date.now();
      if (now - lastMoveRef.current < MOVE_THROTTLE_MS) return;
      lastMoveRef.current = now;
      lastInputRef.current = now;
      reportInput(now);
    };

    for (const name of INPUT_EVENTS) window.addEventListener(name, bumpFromUser, { passive: true });
    window.addEventListener('pointermove', onMove, { passive: true });

    // Speech and new questions arrive through the store, outside React renders.
    const unsubscribe = useInterviewSessionStore.subscribe((state, prev) => {
      if (
        state.partialTranscript !== prev.partialTranscript ||
        state.transcriptHistory.length !== prev.transcriptHistory.length
      ) {
        bump();
      }
    });

    const timer = window.setInterval(() => {
      if (Date.now() - lastInputRef.current >= idleMs) {
        window.clearInterval(timer);
        onIdleRef.current();
      }
    }, CHECK_EVERY_MS);

    return () => {
      window.clearInterval(timer);
      unsubscribe();
      for (const name of INPUT_EVENTS) window.removeEventListener(name, bumpFromUser);
      window.removeEventListener('pointermove', onMove);
    };
  }, [enabled, idleMs]);
}
