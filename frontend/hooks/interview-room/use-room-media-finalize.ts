'use client';

import { useEffect, useRef, useState } from 'react';
import { showToast } from '@/components/toast-stack';
import type { TFunction } from '@/lib/i18n';
import type { InterviewSessionStore } from '@/stores/interview-session-store';
import type { RoomGate } from './types';

/** Back-off before re-trying a failed media finalize (stop → manifest). */
const MEDIA_FINALIZE_RETRY_MS = 3000;

interface UseRoomMediaFinalizeOptions {
  sessionId: string;
  phase: InterviewSessionStore['phase'];
  roomGate: RoomGate;
  setRoomGate: (gate: RoomGate) => void;
  stopMedia: () => Promise<unknown>;
  stopMic: () => unknown;
  finalizeManifest: () => Promise<unknown>;
  router: { push: (href: string) => void };
  t: TFunction;
}

/**
 * Terminal phases: on completion stop media + mic, finalize the manifest and
 * navigate (retrying on failure); on failure stop media and show the overlay.
 */
export function useRoomMediaFinalize({
  sessionId,
  phase,
  roomGate,
  setRoomGate,
  stopMedia,
  stopMic,
  finalizeManifest,
  router,
  t,
}: UseRoomMediaFinalizeOptions): void {
  const [mediaFinalizeRetry, setMediaFinalizeRetry] = useState(0);
  const mediaFinalizingRef = useRef(false);
  const mediaFinalizeRetryTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (
      phase !== 'completed' ||
      roomGate !== 'active' ||
      mediaFinalizingRef.current
    ) {
      return;
    }
    mediaFinalizingRef.current = true;

    void (async () => {
      try {
        await stopMedia();
        await stopMic();
        await finalizeManifest();
        setRoomGate('completed');
        router.push(`/interview/${sessionId}/complete`);
      } catch {
        // Keep the room open and retry the original media blobs. Navigating
        // away here used to turn a short network outage into a lost recording.
        showToast(t('toast.mediaSyncRetry'), 'warning', 5000);
        mediaFinalizeRetryTimerRef.current = window.setTimeout(() => {
          mediaFinalizeRetryTimerRef.current = null;
          mediaFinalizingRef.current = false;
          setMediaFinalizeRetry((value) => value + 1);
        }, MEDIA_FINALIZE_RETRY_MS);
      }
    })();
  }, [
    phase,
    roomGate,
    stopMedia,
    stopMic,
    finalizeManifest,
    router,
    setRoomGate,
    sessionId,
    t,
    mediaFinalizeRetry,
  ]);

  // Unmount-only: a pending finalize retry must not set state on a dead room.
  useEffect(() => {
    return () => {
      if (mediaFinalizeRetryTimerRef.current != null) {
        window.clearTimeout(mediaFinalizeRetryTimerRef.current);
        mediaFinalizeRetryTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (phase === 'failed') {
      void (async () => {
        await stopMedia();
        await stopMic();
        setRoomGate('system_failed');
      })();
    }
  }, [phase, stopMedia, stopMic, setRoomGate]);
}
