'use client';

import { useCallback, useRef } from 'react';

/**
 * Recording timeline SoT for the room: elapsed MediaRecorder time excluding
 * proctor pauses. Shared with the gateway via media:recording_clock.
 */
export function useRecordingTimeline() {
  const recordingOriginRef = useRef<number | null>(null);
  const pausedAccumRef = useRef(0);
  const pauseStartedRef = useRef<number | null>(null);

  const getRecordingElapsedMs = useCallback((): number | null => {
    if (recordingOriginRef.current == null) return null;
    if (pauseStartedRef.current != null) {
      // Frozen during proctor pause — MediaRecorder is not advancing.
      return Math.max(
        0,
        pauseStartedRef.current -
          recordingOriginRef.current -
          pausedAccumRef.current,
      );
    }
    return Math.max(
      0,
      performance.now() -
        recordingOriginRef.current -
        pausedAccumRef.current,
    );
  }, []);

  /** Media (re)started: set the origin once, or close the current pause. */
  const markRecordingStarted = useCallback(() => {
    if (recordingOriginRef.current == null) {
      recordingOriginRef.current = performance.now();
      pausedAccumRef.current = 0;
      pauseStartedRef.current = null;
    } else if (pauseStartedRef.current != null) {
      pausedAccumRef.current += performance.now() - pauseStartedRef.current;
      pauseStartedRef.current = null;
    }
  }, []);

  /** Media stopped by the proctor: freeze the clock until resume. */
  const markRecordingPaused = useCallback(() => {
    if (pauseStartedRef.current == null) {
      pauseStartedRef.current = performance.now();
    }
  }, []);

  return { getRecordingElapsedMs, markRecordingStarted, markRecordingPaused };
}
