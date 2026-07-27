'use client';

import { useCallback, useEffect, useRef } from 'react';
import { useInterviewSessionStore } from '@/stores/interview-session-store';

/**
 * TTS playback via HTMLAudioElement (not Web Audio).
 *
 * Web Audio BufferSource + AudioContext frequently stays suspended when the
 * interview tab loses focus (undocked DevTools, another window) while the page
 * is still "fullscreen". Then onended never fires, isTTSPlaying sticks true,
 * the mic stays paused, and the candidate only "sees a reaction" after Esc
 * (proctor stopPlayback). HTMLAudio is far more reliable under that focus model.
 *
 * Hard wall-clock cap: never leave isTTSPlaying true longer than MAX_TTS_MS.
 * Per-chunk: if onended never fires (common under fullscreen focus quirks),
 * advance using audio.duration so the mic is not muted for the full MAX_TTS_MS.
 */
const MAX_TTS_MS = 20_000;
const CHUNK_WATCHDOG_PAD_MS = 750;

function chunkToBlob(chunk: ArrayBuffer): Blob {
  const u8 = new Uint8Array(chunk);
  // RIFF....WAVE (Piper)
  if (
    u8.length >= 12 &&
    u8[0] === 0x52 &&
    u8[1] === 0x49 &&
    u8[2] === 0x46 &&
    u8[3] === 0x46
  ) {
    return new Blob([chunk], { type: 'audio/wav' });
  }
  // ID3 / MPEG frame (Edge TTS)
  if (u8.length >= 3 && u8[0] === 0x49 && u8[1] === 0x44 && u8[2] === 0x33) {
    return new Blob([chunk], { type: 'audio/mpeg' });
  }
  if (u8.length >= 2 && u8[0] === 0xff && (u8[1] & 0xe0) === 0xe0) {
    return new Blob([chunk], { type: 'audio/mpeg' });
  }
  return new Blob([chunk], { type: 'audio/wav' });
}

export function useTTSPlayer() {
  const queueRef = useRef<Blob[]>([]);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const objectUrlRef = useRef<string | null>(null);
  const playingRef = useRef(false);
  const generationRef = useRef(0);
  const maxTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const chunkTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /**
   * Single source of truth for "audio must stay silent" (proctor pause,
   * fullscreen exit, interrupt, barge-in). While suspended: incoming chunks
   * are dropped and the focus/visibility "kick" never restarts playback.
   */
  const suspendedRef = useRef(false);

  const setTTSPlaying = useInterviewSessionStore((s) => s.setTTSPlaying);
  const isTTSPlaying = useInterviewSessionStore((s) => s.isTTSPlaying);

  const clearMaxTimer = useCallback(() => {
    if (maxTimerRef.current) {
      clearTimeout(maxTimerRef.current);
      maxTimerRef.current = null;
    }
  }, []);

  const clearChunkTimer = useCallback(() => {
    if (chunkTimerRef.current) {
      clearTimeout(chunkTimerRef.current);
      chunkTimerRef.current = null;
    }
  }, []);

  const revokeUrl = useCallback(() => {
    if (objectUrlRef.current) {
      URL.revokeObjectURL(objectUrlRef.current);
      objectUrlRef.current = null;
    }
  }, []);

  const stopCurrentAudio = useCallback(() => {
    clearChunkTimer();
    const audio = audioRef.current;
    if (audio) {
      audio.onended = null;
      audio.onerror = null;
      try {
        audio.pause();
      } catch {
        // ignore
      }
      audio.removeAttribute('src');
      audio.load();
      audioRef.current = null;
    }
    revokeUrl();
  }, [clearChunkTimer, revokeUrl]);

  const markIdle = useCallback(() => {
    playingRef.current = false;
    clearMaxTimer();
    clearChunkTimer();
    queueRef.current = [];
    stopCurrentAudio();
    setTTSPlaying(false);
  }, [clearChunkTimer, clearMaxTimer, setTTSPlaying, stopCurrentAudio]);

  const armMaxTimer = useCallback(
    (generation: number) => {
      clearMaxTimer();
      maxTimerRef.current = setTimeout(() => {
        maxTimerRef.current = null;
        if (generation !== generationRef.current) return;
        console.warn('[useTTSPlayer] MAX_TTS_MS reached — forcing idle so mic can open');
        generationRef.current += 1;
        markIdle();
      }, MAX_TTS_MS);
    },
    [clearMaxTimer, markIdle],
  );

  const playNextRef = useRef<((generation: number) => void) | undefined>(undefined);

  useEffect(() => {
    playNextRef.current = (generation: number) => {
      if (generation !== generationRef.current) return;
      // Suspend must win over a queued playNext from before pause.
      if (suspendedRef.current) {
        playingRef.current = false;
        clearMaxTimer();
        clearChunkTimer();
        queueRef.current = [];
        stopCurrentAudio();
        setTTSPlaying(false);
        return;
      }

      const next = queueRef.current.shift();
      if (!next) {
        playingRef.current = false;
        clearMaxTimer();
        clearChunkTimer();
        setTTSPlaying(false);
        return;
      }

      stopCurrentAudio();
      const url = URL.createObjectURL(next);
      objectUrlRef.current = url;
      const audio = new Audio(url);
      audioRef.current = audio;

      const advance = () => {
        clearChunkTimer();
        if (generation !== generationRef.current) return;
        revokeUrl();
        audioRef.current = null;
        playNextRef.current?.(generation);
      };

      audio.onended = advance;
      audio.onerror = () => {
        console.error('[useTTSPlayer] HTMLAudio playback error, skipping chunk');
        advance();
      };
      audio.onloadedmetadata = () => {
        if (generation !== generationRef.current) return;
        const dur = audio.duration;
        if (!Number.isFinite(dur) || dur <= 0) return;
        clearChunkTimer();
        chunkTimerRef.current = setTimeout(() => {
          chunkTimerRef.current = null;
          if (generation !== generationRef.current) return;
          console.warn(
            '[useTTSPlayer] chunk watchdog — onended missed; forcing advance so mic can open',
          );
          advance();
        }, dur * 1000 + CHUNK_WATCHDOG_PAD_MS);
      };

      void audio.play().catch((err) => {
        console.error('[useTTSPlayer] audio.play() failed:', err);
        clearChunkTimer();
        revokeUrl();
        audioRef.current = null;
        // Do not leave mic muted if autoplay is blocked.
        generationRef.current += 1;
        markIdle();
      });
    };
  }, [clearChunkTimer, clearMaxTimer, markIdle, revokeUrl, setTTSPlaying, stopCurrentAudio]);

  const unlockAudio = useCallback(() => {
    // Warm an Audio element inside the user gesture so later play() is allowed.
    try {
      const warm = new Audio();
      warm.src =
        'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAESsAACJWAAACABAAZGF0YQAAAAA=';
      void warm.play().then(
        () => {
          warm.pause();
        },
        () => {
          // ignore
        },
      );
    } catch {
      // ignore
    }
  }, []);

  const enqueueChunk = useCallback(
    (chunk: ArrayBuffer) => {
      // Drop late/stray chunks while suspended so nothing can keep talking
      // after a pause, interrupt or barge-in.
      if (suspendedRef.current) return;
      const generation = generationRef.current;
      const blob = chunkToBlob(chunk);
      queueRef.current.push(blob);
      setTTSPlaying(true);

      if (!playingRef.current) {
        playingRef.current = true;
        armMaxTimer(generation);
        playNextRef.current?.(generation);
      }
    },
    [armMaxTimer, setTTSPlaying],
  );

  const stopPlayback = useCallback(() => {
    generationRef.current += 1;
    markIdle();
  }, [markIdle]);

  /** Stop now and refuse any further playback until resumePlayback(). */
  const suspendPlayback = useCallback(() => {
    suspendedRef.current = true;
    stopPlayback();
  }, [stopPlayback]);

  /** Allow playback again (new question / interview resumed). */
  const resumePlayback = useCallback(() => {
    suspendedRef.current = false;
  }, []);

  // Only re-arm playback for autoplay/focus recovery while the interview is
  // genuinely active (in fullscreen) and NOT suspended. Exiting fullscreen must
  // never restart audio — that was the "AI keeps talking after Esc" bug.
  useEffect(() => {
    const kick = () => {
      if (suspendedRef.current) return;
      if (typeof document !== 'undefined' && !document.fullscreenElement) return;
      const audio = audioRef.current;
      if (audio && audio.paused && playingRef.current) {
        void audio.play().catch(() => {
          /* ignore */
        });
      }
    };
    document.addEventListener('visibilitychange', kick);
    window.addEventListener('focus', kick);
    return () => {
      document.removeEventListener('visibilitychange', kick);
      window.removeEventListener('focus', kick);
    };
  }, []);

  useEffect(() => {
    return () => {
      generationRef.current += 1;
      clearMaxTimer();
      stopCurrentAudio();
      queueRef.current = [];
    };
  }, [clearMaxTimer, stopCurrentAudio]);

  return {
    enqueueChunk,
    isPlaying: isTTSPlaying,
    stopPlayback,
    suspendPlayback,
    resumePlayback,
    unlockAudio,
  };
}
