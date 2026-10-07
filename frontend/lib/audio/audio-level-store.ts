import { useSyncExternalStore } from 'react';

/**
 * Tiny external store for the live mic level (0..1).
 *
 * The meter updates ~10×/s. Keeping it in React state re-rendered the whole
 * interview room on every tick; with this store only the component that
 * subscribes (the orb) re-renders.
 */
export interface AudioLevelSource {
  getLevel: () => number;
  subscribe: (listener: () => void) => () => void;
}

export interface AudioLevelStore extends AudioLevelSource {
  setLevel: (level: number) => void;
}

/** Changes smaller than this are invisible on the orb; skip the notify. */
const LEVEL_EPSILON = 0.01;

export function createAudioLevelStore(): AudioLevelStore {
  let level = 0;
  const listeners = new Set<() => void>();
  return {
    getLevel: () => level,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    setLevel: (next) => {
      const clamped = Number.isFinite(next) ? Math.max(0, Math.min(1, next)) : 0;
      if (Math.abs(clamped - level) < LEVEL_EPSILON && !(clamped === 0 && level !== 0)) {
        return;
      }
      level = clamped;
      listeners.forEach((listener) => listener());
    },
  };
}

const ZERO_SOURCE: AudioLevelSource = {
  getLevel: () => 0,
  subscribe: () => () => undefined,
};

/** Subscribe to a level source; re-renders only the calling component. */
export function useAudioLevel(source: AudioLevelSource | null | undefined): number {
  const active = source ?? ZERO_SOURCE;
  return useSyncExternalStore(active.subscribe, active.getLevel, () => 0);
}
