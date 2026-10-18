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

const SILENT_WAV_SAMPLE_RATE = 8000;
/** 20 ms of silence: enough for Firefox to accept the media metadata. */
const SILENT_WAV_SAMPLES = 160;

/**
 * Builds a valid 16-bit mono PCM WAV of silence. The previous hard-coded
 * warm-up clip had a 0-byte data chunk, which Firefox rejects with
 * NS_ERROR_DOM_MEDIA_METADATA_ERR, so the autoplay unlock never happened.
 */
export function buildSilentWav(
  samples = SILENT_WAV_SAMPLES,
  sampleRate = SILENT_WAV_SAMPLE_RATE,
): Uint8Array {
  const dataBytes = samples * 2;
  const bytes = new Uint8Array(44 + dataBytes);
  const view = new DataView(bytes.buffer);
  const ascii = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i += 1) {
      view.setUint8(offset + i, text.charCodeAt(i));
    }
  };
  ascii(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  ascii(8, 'WAVE');
  ascii(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM fmt chunk size
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // byte rate
  view.setUint16(32, 2, true); // block align
  view.setUint16(34, 16, true); // bits per sample
  ascii(36, 'data');
  view.setUint32(40, dataBytes, true);
  return bytes; // samples stay zero = silence
}

let silentWavDataUri: string | null = null;

export function getSilentWavDataUri(): string {
  if (!silentWavDataUri) {
    let binary = '';
    for (const byte of buildSilentWav()) binary += String.fromCharCode(byte);
    silentWavDataUri = `data:audio/wav;base64,${btoa(binary)}`;
  }
  return silentWavDataUri;
}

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
      warmupAudio.src = getSilentWavDataUri();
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

  // Resume whenever the page becomes visible / focused again. This must not
  // depend on fullscreen: iPhone has no element fullscreen, and an exited
  // fullscreen is the proctor guard's business, not a reason to stay muted.
  useEffect(() => {
    const resumeBrowserAudio = () => {
      if (suspendedRef.current) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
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
