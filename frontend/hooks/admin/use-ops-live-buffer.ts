'use client';

import { useEffect } from 'react';
import { clockOffsetMs, errorSample, sampleFromStatus, useOpsLiveStore } from '@/stores/ops-live-store';
import { useOpsStatus } from './use-ops-status';

/**
 * Feeds every status poll (success or failure) into the live ring buffer.
 * Mounted once by the monitor layout; samples are de-duplicated by id.
 * One clock for both kinds: successes carry the server's `collectedAt`;
 * failures use the client error time shifted by the last known server-client
 * offset (plain client time until a poll has succeeded).
 */
export function useOpsLiveBuffer(): void {
  const { data, dataUpdatedAt, errorUpdatedAt } = useOpsStatus();
  const append = useOpsLiveStore((s) => s.append);
  const setClockOffset = useOpsLiveStore((s) => s.setClockOffset);

  useEffect(() => {
    if (!data || !dataUpdatedAt) return;
    setClockOffset(clockOffsetMs(data, dataUpdatedAt));
    append(sampleFromStatus(data));
  }, [append, setClockOffset, data, dataUpdatedAt]);

  useEffect(() => {
    if (!errorUpdatedAt) return;
    append(errorSample(errorUpdatedAt + useOpsLiveStore.getState().clockOffsetMs));
  }, [append, errorUpdatedAt]);
}

/** Read side for the live charts. */
export function useOpsLiveSamples() {
  return useOpsLiveStore((s) => s.samples);
}
