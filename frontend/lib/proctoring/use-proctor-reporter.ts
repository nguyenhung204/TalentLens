'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { CaptureFlag } from '@/lib/browser-capabilities';
import { ProctorEventReporter } from './event-reporter';
import type { MicSignal } from './types';

export interface MicSignalReport {
  signal: MicSignal;
  /** 'start' opens an episode, 'end' closes it. `mic_ended` is terminal: send 'start' only. */
  phase: 'start' | 'end';
  /** When the condition began (e.g. low input detected after 8 s → began 8 s ago). */
  atWallMs?: number;
  questionIndex?: number;
}

export interface ProctorReporterHandle {
  reporter: ProctorEventReporter;
  /** Session capture flag (decisions #2/#3), sent once per session as `capture_flag`. */
  reportCaptureFlag: (flag: CaptureFlag, meta?: Record<string, unknown>) => void;
  /**
   * Mic-side signals. T1a's audio recorder exposes mic_muted / mic_ended /
   * low_input_level callbacks; the room wires them here (see results/R4-T1b).
   */
  reportMicSignal: (report: MicSignalReport) => void;
}

interface UseProctorReporterOptions {
  sessionId: string;
  getRecordingElapsedMs: () => number | null;
}

/**
 * One reporter per session: batches proctoring episodes to P3, flushes on
 * tab hide, and fires the remainder with `keepalive` on `pagehide`.
 */
export function useProctorReporter({
  sessionId,
  getRecordingElapsedMs,
}: UseProctorReporterOptions): ProctorReporterHandle {
  const elapsedRef = useRef(getRecordingElapsedMs);
  useEffect(() => {
    elapsedRef.current = getRecordingElapsedMs;
  }, [getRecordingElapsedMs]);

  const [reporter, setReporter] = useState(
    () => new ProctorEventReporter({ sessionId, getElapsedMs: () => elapsedRef.current() }),
  );
  const [reporterSession, setReporterSession] = useState(sessionId);
  if (reporterSession !== sessionId) {
    // New session in the same mount: start a fresh reporter (render-phase reset).
    setReporterSession(sessionId);
    setReporter(new ProctorEventReporter({ sessionId, getElapsedMs: () => elapsedRef.current() }));
  }

  const micEpisodesRef = useRef(new Map<MicSignal, string>());

  useEffect(() => {
    reporter.activate();
    const onPageHide = () => reporter.flushOnPageHide();
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') void reporter.flush();
    };
    window.addEventListener('pagehide', onPageHide);
    document.addEventListener('visibilitychange', onVisibility);
    const micEpisodes = micEpisodesRef.current;
    return () => {
      window.removeEventListener('pagehide', onPageHide);
      document.removeEventListener('visibilitychange', onVisibility);
      micEpisodes.clear();
      reporter.dispose();
    };
  }, [reporter]);

  const reportCaptureFlag = useCallback(
    (flag: CaptureFlag, meta?: Record<string, unknown>) => {
      reporter.instantOnce('capture_flag', flag, { meta: { ...(meta ?? {}), flag } });
    },
    [reporter],
  );

  const reportMicSignal = useCallback(
    ({ signal, phase, atWallMs, questionIndex }: MicSignalReport) => {
      const episodes = micEpisodesRef.current;
      const openId = episodes.get(signal);
      if (phase === 'end') {
        if (openId) reporter.end(openId, { atWallMs });
        episodes.delete(signal);
        return;
      }
      if (openId) return;
      if (signal === 'mic_ended') {
        reporter.instant(signal, { atWallMs, questionIndex });
        return;
      }
      episodes.set(signal, reporter.begin(signal, { atWallMs, questionIndex }));
    },
    [reporter],
  );

  return { reporter, reportCaptureFlag, reportMicSignal };
}
