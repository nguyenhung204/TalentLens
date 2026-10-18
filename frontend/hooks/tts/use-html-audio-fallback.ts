'use client';

import {
  useCallback,
  useEffect,
  useRef,
  type MutableRefObject,
} from 'react';
import { chunkToBlob } from '@/lib/audio/tts-chunk';
import { reportTtsBlocked, reportTtsUnblocked } from '@/lib/audio/tts-audio-status';

const HTML_AUDIO_TTS_SOURCE = 'html-audio';

const MAX_TTS_MS = 90_000;
const CHUNK_WATCHDOG_PAD_MS = 400;

interface UseHtmlAudioFallbackOptions {
  generationRef: MutableRefObject<number>;
  suspendedRef: MutableRefObject<boolean>;
  playingRef: MutableRefObject<boolean>;
  onFirstAudible: () => void;
  onPlayingChange: (playing: boolean) => void;
}

/** Sequential browser-native fallback for chunks Web Audio cannot schedule. */
export function useHtmlAudioFallback({
  generationRef,
  suspendedRef,
  playingRef,
  onFirstAudible,
  onPlayingChange,
}: UseHtmlAudioFallbackOptions) {
  const queueRef = useRef<Blob[]>([]);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const urlRef = useRef<string | null>(null);
  const chunkTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const maxTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const playNextRef = useRef<((generation: number) => void) | null>(null);

  const clearChunkTimer = useCallback(() => {
    if (chunkTimerRef.current) {
      clearTimeout(chunkTimerRef.current);
      chunkTimerRef.current = null;
    }
  }, []);

  const clearMaxTimer = useCallback(() => {
    if (maxTimerRef.current) {
      clearTimeout(maxTimerRef.current);
      maxTimerRef.current = null;
    }
  }, []);

  const stopCurrent = useCallback(() => {
    clearChunkTimer();
    const audio = audioRef.current;
    if (audio) {
      audio.onended = null;
      audio.onerror = null;
      try {
        audio.pause();
      } catch {
        // Ignore a browser teardown race.
      }
      audio.removeAttribute('src');
      audio.load();
      audioRef.current = null;
    }
    if (urlRef.current) {
      URL.revokeObjectURL(urlRef.current);
      urlRef.current = null;
    }
  }, [clearChunkTimer]);

  const stop = useCallback(() => {
    stopCurrent();
    clearMaxTimer();
    queueRef.current = [];
    reportTtsUnblocked(HTML_AUDIO_TTS_SOURCE);
  }, [clearMaxTimer, stopCurrent]);

  const finish = useCallback(() => {
    playingRef.current = false;
    clearMaxTimer();
    onPlayingChange(false);
  }, [clearMaxTimer, onPlayingChange, playingRef]);

  useEffect(() => {
    playNextRef.current = (generation: number) => {
      if (generation !== generationRef.current) return;
      if (suspendedRef.current) {
        stop();
        finish();
        return;
      }
      const next = queueRef.current.shift();
      if (!next) {
        finish();
        return;
      }

      stopCurrent();
      const url = URL.createObjectURL(next);
      urlRef.current = url;
      const audio = new Audio(url);
      audioRef.current = audio;
      const advance = () => {
        clearChunkTimer();
        if (generation !== generationRef.current) return;
        if (urlRef.current) {
          URL.revokeObjectURL(urlRef.current);
          urlRef.current = null;
        }
        audioRef.current = null;
        playNextRef.current?.(generation);
      };
      audio.onended = advance;
      audio.onerror = advance;
      audio.onloadedmetadata = () => {
        if (generation !== generationRef.current) return;
        const duration = audio.duration;
        if (!Number.isFinite(duration) || duration <= 0) return;
        clearChunkTimer();
        chunkTimerRef.current = setTimeout(
          advance,
          duration * 1000 + CHUNK_WATCHDOG_PAD_MS,
        );
      };
      void audio.play().then(
        () => onFirstAudible(),
        (error: unknown) => {
          console.warn('[TTS HTML fallback] play() rejected — dropping turn', error);
          generationRef.current += 1;
          stop();
          finish();
        },
      );
    };
  }, [
    clearChunkTimer,
    finish,
    generationRef,
    onFirstAudible,
    stop,
    stopCurrent,
    suspendedRef,
  ]);

  const enqueue = useCallback(
    (chunk: ArrayBuffer, generation: number) => {
      queueRef.current.push(chunkToBlob(chunk));
      onPlayingChange(true);
      if (playingRef.current) return;

      playingRef.current = true;
      clearMaxTimer();
      maxTimerRef.current = setTimeout(() => {
        maxTimerRef.current = null;
        if (generation !== generationRef.current) return;
        console.warn('[TTS HTML fallback] MAX_TTS_MS reached — forcing idle');
        generationRef.current += 1;
        stop();
        finish();
      }, MAX_TTS_MS);
      playNextRef.current?.(generation);
    },
    [clearMaxTimer, finish, generationRef, onPlayingChange, playingRef, stop],
  );

  /**
   * Resume after the page was hidden / interrupted. A rejected play() (no
   * user activation on iOS) is logged and surfaced as the shared
   * "tap to continue listening" prompt, whose tap retries play().
   */
  const resume = useCallback(() => {
    const audio = audioRef.current;
    if (!audio?.paused || !playingRef.current) return;
    audio.play().then(
      () => reportTtsUnblocked(HTML_AUDIO_TTS_SOURCE),
      (error: unknown) => {
        console.warn('[TTS HTML fallback] resume failed', error);
        reportTtsBlocked(HTML_AUDIO_TTS_SOURCE, async () => {
          const current = audioRef.current;
          if (!current || !current.paused) return true;
          try {
            await current.play();
            return true;
          } catch (retryError) {
            console.warn('[TTS HTML fallback] resume from tap failed', retryError);
            return false;
          }
        });
      },
    );
  }, [playingRef]);

  const hasActiveAudio = useCallback(() => Boolean(audioRef.current), []);

  useEffect(() => stop, [stop]);

  return {
    enqueue,
    stop,
    resume,
    hasActiveAudio,
  };
}
