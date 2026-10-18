'use client';

import { useCallback, useEffect, useRef } from 'react';
import { emitMicHealth, type MicHealthEvent } from './mic-health-events';
import { isDocumentVisible, watchMicTrack } from './mic-track-watch';

export type MicRecoverResult = 'ok' | 'failed' | 'stale';

interface UseMicTrackRecoveryOptions {
  /** Re-acquire the mic and start a new capture segment. */
  recover: () => Promise<MicRecoverResult>;
  onEvent?: (event: MicHealthEvent) => void;
}

/**
 * iOS ends the mic track when Safari is backgrounded (~30 s) or the screen
 * locks; an unplugged device ends it anywhere. An ended track never resumes,
 * so once the page is visible again the capture is re-opened (getUserMedia +
 * new segment). Mute/unmute (call, Siri) is only reported.
 */
export function useMicTrackRecovery({ recover, onEvent }: UseMicTrackRecoveryOptions) {
  const recoverRef = useRef(recover);
  const onEventRef = useRef(onEvent);
  useEffect(() => {
    recoverRef.current = recover;
    onEventRef.current = onEvent;
  }, [recover, onEvent]);

  const trackRef = useRef<MediaStreamTrack | null>(null);
  const detachRef = useRef<(() => void) | null>(null);
  const lostAtRef = useRef<number | null>(null);
  const mutedAtRef = useRef<number | null>(null);
  const recoveringRef = useRef(false);

  const emit = useCallback((event: MicHealthEvent) => {
    emitMicHealth(event);
    onEventRef.current?.(event);
  }, []);

  const runRecovery = useCallback(async () => {
    const lostAt = lostAtRef.current;
    if (lostAt == null || recoveringRef.current || !isDocumentVisible()) return;
    recoveringRef.current = true;
    lostAtRef.current = null;
    try {
      const result = await recoverRef.current();
      if (result === 'ok') {
        emit({ type: 'mic_recovered', atMs: Date.now(), gapMs: Date.now() - lostAt });
      } else if (result === 'failed') {
        emit({ type: 'mic_recover_failed', atMs: Date.now() });
      }
    } catch (error) {
      console.warn('[audio-recorder] mic recovery failed', error);
      emit({ type: 'mic_recover_failed', atMs: Date.now() });
    } finally {
      recoveringRef.current = false;
    }
  }, [emit]);

  const unwatch = useCallback(() => {
    detachRef.current?.();
    detachRef.current = null;
    trackRef.current = null;
    // A capture torn down on purpose cancels a recovery still waiting for
    // the page to become visible.
    if (!recoveringRef.current) lostAtRef.current = null;
    if (mutedAtRef.current != null) {
      const startedAt = mutedAtRef.current;
      mutedAtRef.current = null;
      emit({ type: 'mic_muted', phase: 'end', atMs: Date.now(), durationMs: Date.now() - startedAt });
    }
  }, [emit]);

  const markLost = useCallback(() => {
    if (lostAtRef.current != null) return;
    lostAtRef.current = Date.now();
    emit({ type: 'mic_ended', atMs: lostAtRef.current });
    void runRecovery();
  }, [emit, runRecovery]);

  const watch = useCallback(
    (stream: MediaStream) => {
      detachRef.current?.();
      const track = stream.getAudioTracks?.()[0];
      trackRef.current = track ?? null;
      detachRef.current = watchMicTrack(track, {
        onEnded: markLost,
        onMute: () => {
          if (mutedAtRef.current != null) return;
          mutedAtRef.current = Date.now();
          emit({ type: 'mic_muted', phase: 'start', atMs: mutedAtRef.current, durationMs: 0 });
        },
        onUnmute: () => {
          const startedAt = mutedAtRef.current;
          if (startedAt == null) return;
          mutedAtRef.current = null;
          emit({ type: 'mic_muted', phase: 'end', atMs: Date.now(), durationMs: Date.now() - startedAt });
        },
      });
    },
    [emit, markLost],
  );

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const onVisible = () => {
      if (!isDocumentVisible()) return;
      // A track ended while hidden may not have delivered its event.
      if (trackRef.current?.readyState === 'ended') markLost();
      void runRecovery();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [markLost, runRecovery]);

  return { watch, unwatch };
}
