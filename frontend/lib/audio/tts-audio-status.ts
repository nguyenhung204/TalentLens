'use client';

import { useSyncExternalStore } from 'react';

/**
 * Shared "TTS playback is blocked by the browser" flag. Each playback engine
 * (Web Audio, HTMLAudio fallback) reports itself blocked together with a
 * resumer; the room shows one "tap to continue listening" button whose click
 * runs every resumer inside the user gesture.
 */
type Resumer = () => Promise<boolean> | boolean;

const blocked = new Map<string, Resumer>();
const listeners = new Set<() => void>();

function notify(): void {
  listeners.forEach((listener) => listener());
}

export function reportTtsBlocked(source: string, resumer: Resumer): void {
  const had = blocked.has(source);
  blocked.set(source, resumer);
  if (!had) notify();
}

export function reportTtsUnblocked(source: string): void {
  if (blocked.delete(source)) notify();
}

export function isTtsBlocked(): boolean {
  return blocked.size > 0;
}

/** Must be called from a click/tap handler. */
export async function resumeBlockedTts(): Promise<boolean> {
  const entries = [...blocked.entries()];
  let allOk = true;
  for (const [source, resume] of entries) {
    let ok = false;
    try {
      ok = await resume();
    } catch (error) {
      console.warn('[tts-audio] resume from tap failed', { source, error });
    }
    if (ok) reportTtsUnblocked(source);
    else allOk = false;
  }
  return allOk;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useTtsBlocked(): boolean {
  return useSyncExternalStore(subscribe, isTtsBlocked, () => false);
}

export function resetTtsAudioStatusForTests(): void {
  blocked.clear();
  listeners.clear();
}
