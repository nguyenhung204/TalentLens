'use client';

import { useCallback, useEffect, useRef } from 'react';
import { apiFetch } from '@/lib/api-client';

export type InterruptReason =
  | 'tab_hidden'
  | 'fullscreen_exit'
  | 'screen_share_stopped'
  | 'camera_stopped'
  | 'page_hide';

interface UseProctorGuardOptions {
  sessionId: string;
  questionIndex: number;
  enabled: boolean;
  screenStream: MediaStream | null;
  cameraStream: MediaStream | null;
  onInterrupt: (result: {
    forfeited: boolean;
    attemptsRemaining: number;
    reasons: InterruptReason[];
  }) => void;
  onStopMedia: () => void;
}

const DEBOUNCE_MS = 500;
/** Ignore browser fullscreen drops right after enterFullscreen / screen-share. */
const FULLSCREEN_GRACE_MS = 8_000;

export function useProctorGuard({
  sessionId,
  questionIndex,
  enabled,
  screenStream,
  cameraStream,
  onInterrupt,
  onStopMedia,
}: UseProctorGuardOptions) {
  const isInterruptingRef = useRef(false);
  const pendingReasonsRef = useRef<InterruptReason[]>([]);
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const listenersAttachedRef = useRef(false);
  const fullscreenGraceUntilRef = useRef(0);

  const armFullscreenGrace = useCallback((ms = FULLSCREEN_GRACE_MS) => {
    fullscreenGraceUntilRef.current = Date.now() + ms;
  }, []);

  const flushInterrupt = useCallback(async () => {
    if (isInterruptingRef.current || pendingReasonsRef.current.length === 0) {
      return;
    }
    isInterruptingRef.current = true;
    const reasons = [...new Set(pendingReasonsRef.current)] as InterruptReason[];
    pendingReasonsRef.current = [];

    onStopMedia();

    try {
      const res = await apiFetch(`/interviews/sessions/${sessionId}/interrupt`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          reasons,
          question_index: questionIndex,
          client_metadata: { ts: Date.now() },
        }),
      });
      if (res.ok) {
        const data = await res.json();
        onInterrupt({
          forfeited: data.forfeited,
          attemptsRemaining: data.attempts_remaining,
          reasons,
        });
      } else {
        // The violation still happened even if the API rejected the call —
        // pause the room locally so the candidate is never left unaware.
        // attemptsRemaining -1 signals "server count unknown".
        onInterrupt({ forfeited: false, attemptsRemaining: -1, reasons });
      }
    } catch {
      onInterrupt({ forfeited: false, attemptsRemaining: -1, reasons });
    } finally {
      isInterruptingRef.current = false;
    }
  }, [sessionId, questionIndex, onInterrupt, onStopMedia]);

  const scheduleInterrupt = useCallback(
    (reason: InterruptReason) => {
      if (!enabled || isInterruptingRef.current) return;
      // Browser often drops fullscreen briefly after getDisplayMedia /
      // requestFullscreen — do not treat that as cheating.
      if (
        reason === 'fullscreen_exit' &&
        Date.now() < fullscreenGraceUntilRef.current
      ) {
        return;
      }
      // Stop capture immediately so audio/STT does not keep running under the
      // pause modal while the interrupt API call is debounced.
      if (pendingReasonsRef.current.length === 0) {
        onStopMedia();
      }
      pendingReasonsRef.current.push(reason);

      if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = setTimeout(() => {
        void flushInterrupt();
      }, DEBOUNCE_MS);
    },
    [enabled, flushInterrupt, onStopMedia],
  );

  useEffect(() => {
    if (!enabled) {
      listenersAttachedRef.current = false;
      return;
    }
    if (listenersAttachedRef.current) return;
    listenersAttachedRef.current = true;
    // Fresh arm when proctoring becomes active (post start / resume).
    armFullscreenGrace();

    const onVisibility = () => {
      if (document.hidden) scheduleInterrupt('tab_hidden');
    };

    const onFullscreen = () => {
      if (!document.fullscreenElement) scheduleInterrupt('fullscreen_exit');
    };

    const onPageHide = () => scheduleInterrupt('page_hide');

    document.addEventListener('visibilitychange', onVisibility);
    document.addEventListener('fullscreenchange', onFullscreen);
    window.addEventListener('pagehide', onPageHide);

    const screenTrack = screenStream?.getVideoTracks()[0];
    const cameraTrack = cameraStream?.getVideoTracks()[0];

    const onScreenEnd = () => scheduleInterrupt('screen_share_stopped');
    const onCameraEnd = () => scheduleInterrupt('camera_stopped');

    screenTrack?.addEventListener('ended', onScreenEnd);
    cameraTrack?.addEventListener('ended', onCameraEnd);

    return () => {
      listenersAttachedRef.current = false;
      document.removeEventListener('visibilitychange', onVisibility);
      document.removeEventListener('fullscreenchange', onFullscreen);
      window.removeEventListener('pagehide', onPageHide);
      screenTrack?.removeEventListener('ended', onScreenEnd);
      cameraTrack?.removeEventListener('ended', onCameraEnd);
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
      // Optimistic pause sets roomGate → enabled=false and re-runs this effect.
      // If we only clear the debounce timer here, interrupt never reaches the
      // server (status stays "interviewing") and /resume returns 400 forever
      // while local TTS stays suspended. Flush pending reasons immediately.
      if (pendingReasonsRef.current.length > 0) {
        void flushInterrupt();
      }
    };
  }, [
    enabled,
    screenStream,
    cameraStream,
    scheduleInterrupt,
    flushInterrupt,
    armFullscreenGrace,
  ]);

  const resetGuard = useCallback(() => {
    isInterruptingRef.current = false;
    pendingReasonsRef.current = [];
    listenersAttachedRef.current = false;
    armFullscreenGrace();
  }, [armFullscreenGrace]);

  return { resetGuard, armFullscreenGrace };
}

export async function enterFullscreen(): Promise<boolean> {
  try {
    await document.documentElement.requestFullscreen();
    return true;
  } catch {
    return false;
  }
}
