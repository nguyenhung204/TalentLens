'use client';

import { useEffect, useRef } from 'react';

export interface BackoffOptions {
  initialMs: number;
  maxMs: number;
  /** Multiplier applied per attempt (default 1.5). */
  factor?: number;
}

/** Delay for the Nth consecutive poll (0-based), capped at maxMs. */
export function backoffDelay(
  attempt: number,
  { initialMs, maxMs, factor = 1.5 }: BackoffOptions,
): number {
  const safeAttempt = Math.max(0, attempt);
  return Math.min(maxMs, Math.round(initialMs * Math.pow(factor, safeAttempt)));
}

function isDocumentHidden(): boolean {
  return typeof document !== 'undefined' && document.hidden === true;
}

/**
 * setTimeout that never fires while the tab is hidden: if the delay elapses in
 * the background, the callback waits for the tab to become visible again.
 * Returns a cancel function.
 */
export function scheduleWhenVisible(callback: () => void, delayMs: number): () => void {
  let cancelled = false;
  let onVisible: (() => void) | null = null;

  const detach = () => {
    if (onVisible && typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', onVisible);
    }
    onVisible = null;
  };

  const timer = setTimeout(() => {
    if (cancelled) return;
    if (!isDocumentHidden()) {
      callback();
      return;
    }
    onVisible = () => {
      if (cancelled || isDocumentHidden()) return;
      detach();
      callback();
    };
    document.addEventListener('visibilitychange', onVisible);
  }, delayMs);

  return () => {
    cancelled = true;
    clearTimeout(timer);
    detach();
  };
}

interface UseBackoffPollOptions extends BackoffOptions {
  enabled: boolean;
  /**
   * One poll. Resolve `false` to stop polling (e.g. the job finished).
   * Rejections count as "keep polling" and back off further.
   */
  poll: () => Promise<boolean | void>;
}

/**
 * Sequential poller with exponential backoff that pauses while the tab is
 * hidden. Never overlaps requests (next poll is scheduled after the previous
 * settles), and restarts from `initialMs` whenever it is re-enabled.
 */
export function useBackoffPoll({
  enabled,
  poll,
  initialMs,
  maxMs,
  factor,
}: UseBackoffPollOptions): void {
  const pollRef = useRef(poll);
  useEffect(() => {
    pollRef.current = poll;
  }, [poll]);

  useEffect(() => {
    if (!enabled) return;
    let stopped = false;
    let attempt = 0;
    let cancelScheduled: (() => void) | null = null;

    const scheduleNext = () => {
      if (stopped) return;
      const delay = backoffDelay(attempt, { initialMs, maxMs, factor });
      attempt += 1;
      cancelScheduled = scheduleWhenVisible(() => {
        cancelScheduled = null;
        void run();
      }, delay);
    };

    const run = async () => {
      if (stopped) return;
      let keepGoing: boolean | void = true;
      try {
        keepGoing = await pollRef.current();
      } catch {
        keepGoing = true;
      }
      if (stopped || keepGoing === false) return;
      scheduleNext();
    };

    scheduleNext();
    return () => {
      stopped = true;
      cancelScheduled?.();
    };
  }, [enabled, initialMs, maxMs, factor]);
}
