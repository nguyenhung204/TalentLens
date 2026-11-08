import { describe, it, expect, beforeEach } from 'vitest';
import {
  LIVE_MAX_SAMPLES,
  LIVE_WINDOW_MS,
  appendSample,
  errorSample,
  sampleFromStatus,
  useOpsLiveStore,
  type LiveSample,
} from '@/stores/ops-live-store';
import { healthyStatus, postgresDownStatus } from './admin-ops-fixture';

const T0 = Date.parse('2026-11-08T03:00:00.000Z');

function sampleAt(i: number, stepMs = 15_000): LiveSample {
  const status = healthyStatus({ collectedAt: new Date(T0 + i * stepMs).toISOString() });
  return sampleFromStatus(status);
}

describe('live buffer (AC3.4)', () => {
  beforeEach(() => useOpsLiveStore.getState().reset());

  it('keeps exactly the newest 120 of 130 samples taken 15 s apart', () => {
    let samples: LiveSample[] = [];
    for (let i = 0; i < 130; i++) samples = appendSample(samples, sampleAt(i));
    expect(samples).toHaveLength(LIVE_MAX_SAMPLES);
    expect(samples[0].t).toBe(T0 + 10 * 15_000);
    expect(samples[119].t).toBe(T0 + 129 * 15_000);
  });

  it('drops samples older than 30 minutes relative to the newest one', () => {
    let samples: LiveSample[] = [];
    samples = appendSample(samples, sampleAt(0));
    samples = appendSample(samples, sampleAt(1));
    // 31 minutes later.
    const late = sampleFromStatus(
      healthyStatus({ collectedAt: new Date(T0 + LIVE_WINDOW_MS + 60_000).toISOString() }),
    );
    samples = appendSample(samples, late);
    expect(samples.map((s) => s.t)).toEqual([late.t]);
  });

  it('ignores a sample it already holds (several pages observe the same poll)', () => {
    const s = sampleAt(0);
    expect(appendSample(appendSample([], s), s)).toHaveLength(1);
  });

  it('a failed poll is stored as nulls (a gap, not a zero)', () => {
    const gap = errorSample(T0);
    expect(gap.liveActive).toBeNull();
    expect(gap.kafkaLagTotal).toBeNull();
    expect(Object.values(gap.latency).every((v) => v === null)).toBe(true);
  });

  it('flattens a snapshot; failed DB sections become null', () => {
    const ok = sampleFromStatus(healthyStatus());
    expect(ok).toMatchObject({ liveActive: 1, capacity: 10, outboxPending: 0, dlqOpen: 0, kafkaLagTotal: 0, mailQueued: 0 });
    expect(ok.latency.postgres).toBe(2);
    const down = sampleFromStatus(postgresDownStatus());
    expect(down).toMatchObject({ liveActive: null, outboxPending: null, dlqOpen: null });
  });

  it('the store appends through the same ring rules', () => {
    const { append } = useOpsLiveStore.getState();
    append(sampleAt(0));
    append(sampleAt(0));
    append(sampleAt(1));
    expect(useOpsLiveStore.getState().samples).toHaveLength(2);
  });
});
