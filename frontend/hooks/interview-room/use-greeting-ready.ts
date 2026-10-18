'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { showToast } from '@/components/toast-stack';
import type { TFunction } from '@/lib/i18n';

/**
 * Unlock "I'm ready" after this long when greeting TTS never started
 * (autoplay blocked / TTS failed). Once greeting audio has started, the
 * button waits for it to finish instead.
 */
export const READY_FALLBACK_MS = 3000;

interface UseGreetingReadyOptions {
  isGreeting: boolean;
  greetingQuestionId: string | undefined;
  isTTSPlaying: boolean;
  sendReady: () => Promise<void>;
  stopPlayback: () => void;
  t: TFunction;
}

/** Greeting turn: "I'm ready" enablement and the ready signal (barge-in). */
export function useGreetingReady({
  isGreeting,
  greetingQuestionId,
  isTTSPlaying,
  sendReady,
  stopPlayback,
  t,
}: UseGreetingReadyOptions) {
  const [readyEnabled, setReadyEnabled] = useState(false);
  const [readySent, setReadySent] = useState(false);

  // `!isTTSPlaying` is also true BEFORE the greeting audio starts, so it only
  // counts once this greeting turn has actually been heard playing.
  const greetingTtsStartedRef = useRef(false);

  // New greeting turn: lock the button and arm the never-started fallback.
  useEffect(() => {
    if (!isGreeting || readySent) {
      return;
    }
    greetingTtsStartedRef.current = false;
    setReadyEnabled(false);
    const timer = window.setTimeout(() => {
      if (!greetingTtsStartedRef.current) setReadyEnabled(true);
    }, READY_FALLBACK_MS);
    return () => window.clearTimeout(timer);
  }, [isGreeting, greetingQuestionId, readySent]);

  useEffect(() => {
    if (!isGreeting || readySent) return;
    if (isTTSPlaying) {
      greetingTtsStartedRef.current = true;
      setReadyEnabled(false);
    } else if (greetingTtsStartedRef.current) {
      setReadyEnabled(true);
    }
    // greetingQuestionId: re-latch "started" if a new turn begins mid-playback.
  }, [isGreeting, greetingQuestionId, isTTSPlaying, readySent]);

  useEffect(() => {
    if (!isGreeting) {
      setReadySent(false);
    }
  }, [isGreeting]);

  const handleReady = useCallback(async () => {
    if (readySent) return;
    setReadySent(true);
    // Barge-in only: stop greeting audio without latching proctor-pause.
    // pauseIncomingAudio() would leave TTS suspended and drop Q1 speech
    // (fullscreen → "only listens"). Gateway cancelTTS on session:ready
    // drops in-flight greeting chunks server-side.
    stopPlayback();
    try {
      await sendReady();
    } catch {
      // Preserve a retry path when the workflow did not accept the signal.
      setReadySent(false);
      showToast(t('interview.systemFailedDetail'), 'error');
    }
  }, [readySent, sendReady, stopPlayback, t]);

  return { readyEnabled, readySent, handleReady };
}
