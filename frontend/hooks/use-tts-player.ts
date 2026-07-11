'use client';

import { useCallback, useEffect, useRef } from 'react';
import { useInterviewSessionStore } from '@/stores/interview-session-store';

export function useTTSPlayer() {
  const audioContextRef = useRef<AudioContext | null>(null);
  const queueRef = useRef<ArrayBuffer[]>([]);
  const isPlayingRef = useRef(false);
  const currentSourceRef = useRef<AudioBufferSourceNode | null>(null);

  const setTTSPlaying = useInterviewSessionStore((s) => s.setTTSPlaying);
  const isTTSPlaying = useInterviewSessionStore((s) => s.isTTSPlaying);

  const ensureContext = useCallback((): AudioContext => {
    if (!audioContextRef.current) {
      audioContextRef.current = new AudioContext();
    }
    if (audioContextRef.current.state === 'suspended') {
      audioContextRef.current.resume();
    }
    return audioContextRef.current;
  }, []);

  const playNextRef = useRef<(() => void) | undefined>(undefined);
  useEffect(() => {
    playNextRef.current = () => {
      const ctx = audioContextRef.current;
      if (!ctx) {
        isPlayingRef.current = false;
        setTTSPlaying(false);
        return;
      }

      const chunk = queueRef.current.shift();
      if (!chunk) {
        isPlayingRef.current = false;
        setTTSPlaying(false);
        return;
      }

      ctx.decodeAudioData(chunk.slice(0)).then(
        (audioBuffer) => {
          const source = ctx.createBufferSource();
          source.buffer = audioBuffer;
          source.connect(ctx.destination);
          currentSourceRef.current = source;

          source.onended = () => {
            currentSourceRef.current = null;
            playNextRef.current?.();
          };

          source.start();
        },
        (error) => {
          console.error('[useTTSPlayer] Failed to decode audio chunk, skipping:', error);
          playNextRef.current?.();
        }
      );
    };
  }, [setTTSPlaying]);

  const playNext = useCallback(() => {
    playNextRef.current?.();
  }, []);

  const enqueueChunk = useCallback(
    (chunk: ArrayBuffer) => {
      ensureContext();
      queueRef.current.push(chunk);
      setTTSPlaying(true);

      if (!isPlayingRef.current) {
        isPlayingRef.current = true;
        playNext();
      }
    },
    [ensureContext, playNext, setTTSPlaying]
  );

  const stopPlayback = useCallback(() => {
    queueRef.current = [];

    if (currentSourceRef.current) {
      try {
        currentSourceRef.current.stop();
      } catch {
        // already stopped
      }
      currentSourceRef.current = null;
    }

    isPlayingRef.current = false;
    setTTSPlaying(false);
  }, [setTTSPlaying]);

  // Clean up AudioContext on unmount
  useEffect(() => {
    return () => {
      if (currentSourceRef.current) {
        try {
          currentSourceRef.current.stop();
        } catch {
          // already stopped
        }
      }
      if (audioContextRef.current) {
        audioContextRef.current.close();
        audioContextRef.current = null;
      }
    };
  }, []);

  return { enqueueChunk, isPlaying: isTTSPlaying, stopPlayback };
}
