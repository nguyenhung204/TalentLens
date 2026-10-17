'use client';

import { useCallback, useEffect, useState } from 'react';
import { showToast } from '@/components/toast-stack';
import type { TFunction } from '@/lib/i18n';

/** Fallback before "I'm ready" unlocks when greeting TTS never finishes. */
const READY_FALLBACK_MS = 3000;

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

  // Enable "I'm ready" when TTS finishes OR after 3s fallback (autoplay blocked / TTS failed).
  useEffect(() => {
    if (!isGreeting || readySent) {
      return;
    }
    setReadyEnabled(false);
    const timer = window.setTimeout(() => setReadyEnabled(true), READY_FALLBACK_MS);
    return () => window.clearTimeout(timer);
  }, [isGreeting, greetingQuestionId, readySent]);

  useEffect(() => {
    if (isGreeting && !isTTSPlaying && !readySent) {
      setReadyEnabled(true);
    }
  }, [isGreeting, isTTSPlaying, readySent]);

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
