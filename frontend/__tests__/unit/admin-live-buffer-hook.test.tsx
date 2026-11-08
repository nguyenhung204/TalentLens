import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook } from '@testing-library/react';
import { useOpsLiveStore } from '@/stores/ops-live-store';
import { useOpsLiveBuffer } from '@/hooks/admin/use-ops-live-buffer';
import type { OpsStatus } from '@/features/admin/types';
import { healthyStatus } from './admin-ops-fixture';

/**
 * Tester (job 005, round 2): the hook itself must put failed polls on the
 * server clock. The builder's test only covers the pure helpers, so a hook
 * that forgot the offset (or never stored it) still passed.
 */
type StatusResult = {
  data: OpsStatus | undefined;
  dataUpdatedAt: number;
  errorUpdatedAt: number;
};
let current: StatusResult = { data: undefined, dataUpdatedAt: 0, errorUpdatedAt: 0 };

vi.mock('@/hooks/admin/use-ops-status', () => ({
  useOpsStatus: () => current,
}));

const SERVER_T = Date.parse('2026-11-08T03:00:00.000Z');

describe('useOpsLiveBuffer clock', () => {
  beforeEach(() => {
    useOpsLiveStore.getState().reset();
    current = { data: undefined, dataUpdatedAt: 0, errorUpdatedAt: 0 };
  });

  it('a failed poll 15 s after a success lands 15 s later on the server axis (client 90 s behind)', () => {
    const clientReceived = SERVER_T - 90_000;
    current = {
      data: healthyStatus({ collectedAt: new Date(SERVER_T).toISOString() }),
      dataUpdatedAt: clientReceived,
      errorUpdatedAt: 0,
    };
    const { rerender } = renderHook(() => useOpsLiveBuffer());
    expect(useOpsLiveStore.getState().clockOffsetMs).toBe(90_000);

    current = { ...current, errorUpdatedAt: clientReceived + 15_000 };
    rerender();

    const samples = useOpsLiveStore.getState().samples;
    expect(samples).toHaveLength(2);
    expect(samples[1].t - samples[0].t).toBe(15_000);
    expect(samples[1].liveActive).toBeNull();
  });

  it('client 10 min ahead: the gap is not dropped or misplaced against the 30 min window', () => {
    const clientReceived = SERVER_T + 10 * 60_000;
    current = {
      data: healthyStatus({ collectedAt: new Date(SERVER_T).toISOString() }),
      dataUpdatedAt: clientReceived,
      errorUpdatedAt: 0,
    };
    const { rerender } = renderHook(() => useOpsLiveBuffer());
    current = { ...current, errorUpdatedAt: clientReceived + 15_000 };
    rerender();
    const [ok, gap] = useOpsLiveStore.getState().samples;
    expect(gap.t - ok.t).toBe(15_000);
  });

  it('before any success, a failed poll uses plain client time', () => {
    current = { data: undefined, dataUpdatedAt: 0, errorUpdatedAt: 1_000_000 };
    renderHook(() => useOpsLiveBuffer());
    const samples = useOpsLiveStore.getState().samples;
    expect(samples).toHaveLength(1);
    expect(samples[0].t).toBe(1_000_000);
  });

  it('a snapshot with an unusable collectedAt resets the offset to 0 (no NaN sample time)', () => {
    current = {
      data: healthyStatus({ collectedAt: 'garbage' }),
      dataUpdatedAt: 5_000,
      errorUpdatedAt: 0,
    };
    const { rerender } = renderHook(() => useOpsLiveBuffer());
    expect(useOpsLiveStore.getState().clockOffsetMs).toBe(0);
    current = { ...current, errorUpdatedAt: 20_000 };
    rerender();
    for (const s of useOpsLiveStore.getState().samples) {
      expect(Number.isFinite(s.t)).toBe(true);
    }
  });
});
