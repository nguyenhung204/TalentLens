'use client';

import { useCallback, useEffect, useRef } from 'react';
import { chunkLooksLikeWav, parsePcmWav } from '@/lib/audio/tts-chunk';
import { useInterviewSessionStore } from '@/stores/interview-session-store';
import { useHtmlAudioFallback } from './tts/use-html-audio-fallback';
import { useWebAudioTts } from './tts/use-web-audio-tts';

export type TtsFirstAudibleInfo = {
  /** Milliseconds until the first scheduled packet reaches the output. */
  delayMs: number;
};

type UseTTSPlayerOptions = {
  /** Fires once per synthesis turn when the user can first hear speech. */
  onFirstAudible?: (info: TtsFirstAudibleInfo) => void;
};

/**
 * Public TTS playback facade.
 *
 * Browser-specific playback strategies live in dedicated hooks. This layer
 * owns only turn lifecycle, strategy selection, and the API consumed by the
 * interview session hook.
 */
export function useTTSPlayer(options: UseTTSPlayerOptions = {}) {
  const setTTSPlaying = useInterviewSessionStore((state) => state.setTTSPlaying);
  const isTTSPlaying = useInterviewSessionStore((state) => state.isTTSPlaying);

  const generationRef = useRef(0);
  const suspendedRef = useRef(false);
  const playingRef = useRef(false);
  const explicitStreamLifecycleRef = useRef(false);
  const streamOpenRef = useRef(false);
  const preferWebAudioRef = useRef(true);
  const playheadSentRef = useRef(false);
  const onFirstAudibleRef = useRef(options.onFirstAudible);

  useEffect(() => {
    onFirstAudibleRef.current = options.onFirstAudible;
  }, [options.onFirstAudible]);

  const emitFirstAudible = useCallback((delayMs: number) => {
    if (playheadSentRef.current) return;
    playheadSentRef.current = true;
    onFirstAudibleRef.current?.({
      delayMs: Math.max(0, Math.floor(delayMs)),
    });
  }, []);

  const setPlaying = useCallback(
    (playing: boolean) => {
      setTTSPlaying(playing);
    },
    [setTTSPlaying],
  );

  const emitHtmlFirstAudible = useCallback(() => emitFirstAudible(0), [
    emitFirstAudible,
  ]);

  const {
    enqueue: enqueueWebAudio,
    markStreamEnded: markWebStreamEnded,
    stop: stopWebAudio,
    resume: resumeWebAudio,
    unlock: unlockWebAudio,
  } = useWebAudioTts({
    generationRef,
    playingRef,
    explicitStreamLifecycleRef,
    streamOpenRef,
    onFirstAudible: emitFirstAudible,
    onPlayingChange: setPlaying,
  });

  const {
    enqueue: enqueueHtmlAudio,
    stop: stopHtmlAudio,
    resume: resumeHtmlAudio,
    hasActiveAudio,
  } = useHtmlAudioFallback({
    generationRef,
    suspendedRef,
    playingRef,
    onFirstAudible: emitHtmlFirstAudible,
    onPlayingChange: setPlaying,
  });

  const stopAll = useCallback(() => {
    stopWebAudio();
    stopHtmlAudio();
    playingRef.current = false;
    playheadSentRef.current = false;
    setTTSPlaying(false);
  }, [setTTSPlaying, stopHtmlAudio, stopWebAudio]);

  const unlockAudio = useCallback(() => {
    // Some browsers only allow HTMLAudio after a user gesture. Prime that
    // permission alongside the AudioContext used for gapless PCM playback.
    try {
      const warmupAudio = new Audio();
      warmupAudio.src =
        'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAESsAACJWAAACABAAZGF0YQAAAAA=';
      void warmupAudio.play().then(
        () => warmupAudio.pause(),
        () => undefined,
      );
    } catch {
      // The actual strategy will retry when its first packet arrives.
    }
    unlockWebAudio();
  }, [unlockWebAudio]);

  const enqueueChunk = useCallback(
    (chunk: ArrayBuffer) => {
      if (suspendedRef.current) return;
      const generation = generationRef.current;

      if (preferWebAudioRef.current && chunkLooksLikeWav(chunk)) {
        const packet = parsePcmWav(chunk);
        if (packet && enqueueWebAudio(packet, generation)) return;

        // The browser cannot construct or resume an AudioContext. From here,
        // keep the turn on the broadly-supported native audio element path.
        preferWebAudioRef.current = false;
      }

      enqueueHtmlAudio(chunk, generation);
    },
    [enqueueHtmlAudio, enqueueWebAudio],
  );

  const stopPlayback = useCallback(() => {
    generationRef.current += 1;
    stopAll();
  }, [stopAll]);

  /** Reserve the half-duplex audio lane before the gateway sends a packet. */
  const beginStream = useCallback(() => {
    generationRef.current += 1;
    stopWebAudio();
    stopHtmlAudio();
    explicitStreamLifecycleRef.current = true;
    streamOpenRef.current = true;
    playingRef.current = true;
    setTTSPlaying(true);
  }, [setTTSPlaying, stopHtmlAudio, stopWebAudio]);

  /** Complete the turn after the gateway confirms it flushed all packets. */
  const markStreamEnded = useCallback(() => {
    if (!explicitStreamLifecycleRef.current) return;

    if (preferWebAudioRef.current) {
      markWebStreamEnded();
      return;
    }

    streamOpenRef.current = false;
    if (!hasActiveAudio()) stopAll();
  }, [hasActiveAudio, markWebStreamEnded, stopAll]);

  const suspendPlayback = useCallback(() => {
    suspendedRef.current = true;
    stopPlayback();
  }, [stopPlayback]);

  const resumePlayback = useCallback(() => {
    suspendedRef.current = false;
    resumeWebAudio();
    resumeHtmlAudio();
  }, [resumeHtmlAudio, resumeWebAudio]);

  useEffect(() => {
    const resumeBrowserAudio = () => {
      if (suspendedRef.current) return;
      if (typeof document !== 'undefined' && !document.fullscreenElement) return;
      if (!playingRef.current) return;
      resumeWebAudio();
      resumeHtmlAudio();
    };

    document.addEventListener('visibilitychange', resumeBrowserAudio);
    window.addEventListener('focus', resumeBrowserAudio);
    return () => {
      document.removeEventListener('visibilitychange', resumeBrowserAudio);
      window.removeEventListener('focus', resumeBrowserAudio);
    };
  }, [resumeHtmlAudio, resumeWebAudio]);

  useEffect(() => {
    return () => {
      generationRef.current += 1;
      stopAll();
    };
  }, [stopAll]);

  return {
    enqueueChunk,
    beginStream,
    markStreamEnded,
    isPlaying: isTTSPlaying,
    stopPlayback,
    suspendPlayback,
    resumePlayback,
    unlockAudio,
  };
}
