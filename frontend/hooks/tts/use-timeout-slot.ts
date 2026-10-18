'use client';

import { useCallback, useRef, type MutableRefObject } from 'react';

type TimeoutHandle = ReturnType<typeof setTimeout>;

/** A single named timer: its handle ref plus an idempotent clear. */
export function useTimeoutSlot(): readonly [MutableRefObject<TimeoutHandle | null>, () => void] {
  const ref = useRef<TimeoutHandle | null>(null);
  const clear = useCallback(() => {
    if (ref.current) {
      clearTimeout(ref.current);
      ref.current = null;
    }
  }, []);
  return [ref, clear] as const;
}
