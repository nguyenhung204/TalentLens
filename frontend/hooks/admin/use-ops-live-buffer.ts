'use client';

import { useEffect } from 'react';
import { errorSample, sampleFromStatus, useOpsLiveStore } from '@/stores/ops-live-store';
import { useOpsStatus } from './use-ops-status';

/**
 * Feeds every status poll (success or failure) into the live ring buffer.
 * Mounted once by the monitor layout; samples are de-duplicated by id.
 */
export function useOpsLiveBuffer(): void {
  const { data, dataUpdatedAt, errorUpdatedAt } = useOpsStatus();
  const append = useOpsLiveStore((s) => s.append);

  useEffect(() => {
    if (data && dataUpdatedAt) append(sampleFromStatus(data));
  }, [append, data, dataUpdatedAt]);

  useEffect(() => {
    if (errorUpdatedAt) append(errorSample(errorUpdatedAt));
  }, [append, errorUpdatedAt]);
}

/** Read side for the live charts. */
export function useOpsLiveSamples() {
  return useOpsLiveStore((s) => s.samples);
}
