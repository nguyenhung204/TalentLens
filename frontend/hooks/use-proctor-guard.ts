'use client';

import { useCallback, useEffect, useRef } from 'react';
import { interruptInterview } from '@/features/interviews/api';
import type { InterruptReason } from '@/features/interviews/types';
import {
  FULLSCREEN_CHANGE_EVENTS,
  getFullscreenElement,
  isElementFullscreenSupported,
  isIOSPlatform,
  requestElementFullscreen,
} from '@/lib/browser-capabilities';
import { EpisodeBuilder } from '@/lib/proctoring/episode-builder';
import {
  IOS_TAB_HIDDEN_GRACE_MS,
  PROCTOR_MIN_DURATION_MS,
  type ProctorEventSink,
} from '@/lib/proctoring/types';
import type { MicSignalReport } from '@/lib/proctoring/use-proctor-reporter';

export type { InterruptReason } from '@/features/interviews/types';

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
  /** Proctoring evidence sink (P3). Events are evidence only, never a verdict. */
  reporter?: ProctorEventSink | null;
  /** Mic track mute/ended from the camera stream's audio track. */
  onMicSignal?: (report: MicSignalReport) => void;
  /** Overrides for tests; default is feature detection. */
  isIOS?: boolean;
  fullscreenSupported?: boolean;
}

const DEBOUNCE_MS = 500;
/** Ignore browser fullscreen drops right after enterFullscreen / screen-share. */
const FULLSCREEN_GRACE_MS = 8_000;
/** One copy_paste event per second at most (a held Ctrl+V repeats). */
const COPY_PASTE_THROTTLE_MS = 1_000;

export function useProctorGuard({
  sessionId,
  questionIndex,
  enabled,
  screenStream,
  cameraStream,
  onInterrupt,
  onStopMedia,
  reporter = null,
  onMicSignal,
  isIOS,
  fullscreenSupported,
}: UseProctorGuardOptions) {
  const isInterruptingRef = useRef(false);
  const pendingReasonsRef = useRef<InterruptReason[]>([]);
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const listenersAttachedRef = useRef(false);
  const fullscreenGraceUntilRef = useRef(0);
  const reporterRef = useRef(reporter);
  const onMicSignalRef = useRef(onMicSignal);
  const questionIndexRef = useRef(questionIndex);

  useEffect(() => {
    reporterRef.current = reporter;
    onMicSignalRef.current = onMicSignal;
    questionIndexRef.current = questionIndex;
  }, [reporter, onMicSignal, questionIndex]);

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
      const result = await interruptInterview({
        sessionId,
        reasons,
        questionIndex,
        clientTimestamp: Date.now(),
      });
      onInterrupt({
        forfeited: result.forfeited,
        attemptsRemaining: result.attempts_remaining,
        reasons,
      });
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

    const ios = isIOS ?? isIOSPlatform(typeof navigator === 'undefined' ? undefined : navigator);
    const watchFullscreen = fullscreenSupported ?? isElementFullscreenSupported();
    const eventOpts = () => ({ questionIndex: questionIndexRef.current });

    // ── tab hidden: evidence episode; interrupt (iOS: only after the grace) ──
    let hiddenEventId: string | null = null;
    let hiddenSince: number | null = null;
    let iosGraceTimer: ReturnType<typeof setTimeout> | null = null;
    const clearIosGrace = () => {
      if (iosGraceTimer) clearTimeout(iosGraceTimer);
      iosGraceTimer = null;
    };
    const endHiddenEpisode = () => {
      if (hiddenEventId) reporterRef.current?.end(hiddenEventId);
      hiddenEventId = null;
    };

    // ── window blur ≥ 2 s (focus on another window/monitor, overlay apps) ──
    let blurTimer: ReturnType<typeof setTimeout> | null = null;
    let blurEventId: string | null = null;
    const blurEpisodes = new EpisodeBuilder({
      minDurationMs: PROCTOR_MIN_DURATION_MS.window_blur,
      onStart: (startMs) => {
        blurEventId =
          reporterRef.current?.begin('window_blur', { ...eventOpts(), atWallMs: startMs }) ?? null;
      },
      onEnd: (endMs) => {
        if (blurEventId) reporterRef.current?.end(blurEventId, { atWallMs: endMs });
        blurEventId = null;
      },
    });
    const clearBlurTimer = () => {
      if (blurTimer) clearTimeout(blurTimer);
      blurTimer = null;
    };

    const onVisibility = () => {
      if (document.hidden) {
        // The tab switch, not the blur that preceded it, is the episode.
        clearBlurTimer();
        blurEpisodes.update(false, Date.now());
        hiddenSince = Date.now();
        if (!hiddenEventId) {
          hiddenEventId =
            reporterRef.current?.begin('tab_hidden', {
              ...eventOpts(),
              meta: ios ? { platform: 'ios' } : undefined,
            }) ?? null;
        }
        if (!ios) {
          scheduleInterrupt('tab_hidden');
          return;
        }
        // iOS hides the page on screen lock / notification pull-down: a short
        // hide is logged, not counted as an attempt (decision #5).
        clearIosGrace();
        // Firing at all means the hide lasted the full grace (becoming visible
        // clears the timer), even if the visibility event is still queued.
        iosGraceTimer = setTimeout(() => {
          iosGraceTimer = null;
          scheduleInterrupt('tab_hidden');
        }, IOS_TAB_HIDDEN_GRACE_MS);
        return;
      }
      // Visible again. Timers are frozen in an iOS background tab, so the
      // grace is re-checked against the wall clock here.
      const hiddenFor = hiddenSince === null ? 0 : Date.now() - hiddenSince;
      hiddenSince = null;
      endHiddenEpisode();
      if (ios && iosGraceTimer) {
        clearIosGrace();
        if (hiddenFor >= IOS_TAB_HIDDEN_GRACE_MS) scheduleInterrupt('tab_hidden');
      }
    };

    const onBlur = () => {
      if (document.hidden) return;
      const now = Date.now();
      blurEpisodes.update(true, now);
      clearBlurTimer();
      blurTimer = setTimeout(() => {
        blurTimer = null;
        blurEpisodes.tick(Date.now());
      }, PROCTOR_MIN_DURATION_MS.window_blur);
    };
    const onFocus = () => {
      clearBlurTimer();
      blurEpisodes.update(false, Date.now());
    };

    const onFullscreen = () => {
      if (getFullscreenElement()) return;
      if (Date.now() >= fullscreenGraceUntilRef.current) {
        reporterRef.current?.instant('fullscreen_exit', eventOpts());
      }
      scheduleInterrupt('fullscreen_exit');
    };

    let lastCopyPasteAt = 0;
    const onCopyPaste = (event: Event) => {
      const now = Date.now();
      if (now - lastCopyPasteAt < COPY_PASTE_THROTTLE_MS) return;
      lastCopyPasteAt = now;
      reporterRef.current?.instant('copy_paste', { ...eventOpts(), meta: { action: event.type } });
    };

    const onPageHide = () => scheduleInterrupt('page_hide');

    document.addEventListener('visibilitychange', onVisibility);
    if (watchFullscreen) {
      for (const name of FULLSCREEN_CHANGE_EVENTS) document.addEventListener(name, onFullscreen);
    }
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('blur', onBlur);
    window.addEventListener('focus', onFocus);
    for (const name of ['copy', 'paste', 'cut']) document.addEventListener(name, onCopyPaste);

    const screenTrack = screenStream?.getVideoTracks()[0];
    const cameraTrack = cameraStream?.getVideoTracks()[0];
    const micTrack = cameraStream?.getAudioTracks?.()[0];

    const onScreenEnd = () => {
      reporterRef.current?.instant('screen_ended', eventOpts());
      scheduleInterrupt('screen_share_stopped');
    };
    const onCameraEnd = () => {
      reporterRef.current?.instant('camera_ended', eventOpts());
      scheduleInterrupt('camera_stopped');
    };
    const onMicMute = () =>
      onMicSignalRef.current?.({ signal: 'mic_muted', phase: 'start', ...eventOpts() });
    const onMicUnmute = () =>
      onMicSignalRef.current?.({ signal: 'mic_muted', phase: 'end', ...eventOpts() });
    const onMicEnded = () =>
      onMicSignalRef.current?.({ signal: 'mic_ended', phase: 'start', ...eventOpts() });

    screenTrack?.addEventListener('ended', onScreenEnd);
    cameraTrack?.addEventListener('ended', onCameraEnd);
    micTrack?.addEventListener('mute', onMicMute);
    micTrack?.addEventListener('unmute', onMicUnmute);
    micTrack?.addEventListener('ended', onMicEnded);

    return () => {
      listenersAttachedRef.current = false;
      document.removeEventListener('visibilitychange', onVisibility);
      for (const name of FULLSCREEN_CHANGE_EVENTS) document.removeEventListener(name, onFullscreen);
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('focus', onFocus);
      for (const name of ['copy', 'paste', 'cut']) document.removeEventListener(name, onCopyPaste);
      screenTrack?.removeEventListener('ended', onScreenEnd);
      cameraTrack?.removeEventListener('ended', onCameraEnd);
      micTrack?.removeEventListener('mute', onMicMute);
      micTrack?.removeEventListener('unmute', onMicUnmute);
      micTrack?.removeEventListener('ended', onMicEnded);
      clearIosGrace();
      clearBlurTimer();
      blurEpisodes.close(Date.now());
      endHiddenEpisode();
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
    isIOS,
    fullscreenSupported,
  ]);

  const resetGuard = useCallback(() => {
    isInterruptingRef.current = false;
    pendingReasonsRef.current = [];
    listenersAttachedRef.current = false;
    armFullscreenGrace();
  }, [armFullscreenGrace]);

  return { resetGuard, armFullscreenGrace };
}

/** Standard or webkit-prefixed element fullscreen; false when unsupported or refused. */
export async function enterFullscreen(): Promise<boolean> {
  return requestElementFullscreen();
}
