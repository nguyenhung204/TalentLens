'use client';

import { useEffect, useRef } from 'react';

/**
 * Mic health signals raised by the audio recorder. The room UI shows them to
 * the candidate; the proctoring reporter (R4-T1b) turns them into
 * `proctoring_events` (mic_muted / mic_ended → warning, low_input_level → info).
 * Nothing here calls a proctoring API.
 *
 * `atMs` is wall-clock (Date.now()); consumers map it onto the recording epoch.
 */
export type MicHealthEvent =
  | {
      type: 'low_input_level';
      phase: 'start' | 'end';
      atMs: number;
      /** Quiet-speech time accumulated when the episode started/ended. */
      durationMs: number;
    }
  | {
      type: 'mic_muted';
      phase: 'start' | 'end';
      atMs: number;
      /** 0 on start; mute length on end. */
      durationMs: number;
    }
  | { type: 'mic_ended'; atMs: number }
  | { type: 'mic_recovered'; atMs: number; /** Time without a live mic track. */ gapMs: number }
  | { type: 'mic_recover_failed'; atMs: number };

export type MicHealthListener = (event: MicHealthEvent) => void;

const listeners = new Set<MicHealthListener>();

export function emitMicHealth(event: MicHealthEvent): void {
  listeners.forEach((listener) => {
    try {
      listener(event);
    } catch (error) {
      console.warn('[mic-health] listener failed', error);
    }
  });
}

export function subscribeMicHealth(listener: MicHealthListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Subscribe for the lifetime of a component (latest listener wins). */
export function useMicHealthEvents(listener: MicHealthListener): void {
  const listenerRef = useRef(listener);
  useEffect(() => {
    listenerRef.current = listener;
  }, [listener]);
  useEffect(() => subscribeMicHealth((event) => listenerRef.current(event)), []);
}
