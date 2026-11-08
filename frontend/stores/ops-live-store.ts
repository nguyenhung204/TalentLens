import { create } from 'zustand';
import type { OpsStatus } from '@/features/admin/types';

/** 30 minutes of 15 s polls. */
export const LIVE_MAX_SAMPLES = 120;
export const LIVE_WINDOW_MS = 30 * 60 * 1000;

export const LIVE_LATENCY_KEYS = ['postgres', 'redis', 'kafka', 'temporal', 'ai'] as const;
export type LiveLatencyKey = (typeof LIVE_LATENCY_KEYS)[number];

/**
 * One status poll, flattened for the live charts. A failed poll is stored
 * with `null` values so lines show a gap instead of interpolating.
 */
export interface LiveSample {
  /** Epoch ms of the sample. */
  t: number;
  /** De-duplication key: the snapshot's collectedAt, or the error time. */
  id: string;
  liveActive: number | null;
  capacity: number | null;
  outboxPending: number | null;
  outboxFailed: number | null;
  dlqOpen: number | null;
  kafkaLagTotal: number | null;
  mailQueued: number | null;
  latency: Record<LiveLatencyKey, number | null>;
}

function emptyLatency(): Record<LiveLatencyKey, number | null> {
  return { postgres: null, redis: null, kafka: null, temporal: null, ai: null };
}

function hasError(status: OpsStatus, section: string): boolean {
  return status.errors.includes(section);
}

/** Pure: status snapshot → live sample (sections listed in `errors` become null). */
export function sampleFromStatus(status: OpsStatus): LiveSample {
  const t = Date.parse(status.collectedAt);
  const latency = emptyLatency();
  for (const key of LIVE_LATENCY_KEYS) {
    const value = status.dependencies[key]?.latencyMs;
    latency[key] = typeof value === 'number' && Number.isFinite(value) ? value : null;
  }
  const live = hasError(status, 'liveSessions') ? null : status.liveSessions;
  return {
    t: Number.isFinite(t) ? t : Date.now(),
    id: status.collectedAt,
    liveActive: live ? live.active : null,
    capacity: live ? live.capacity : null,
    outboxPending: hasError(status, 'outbox') ? null : status.outbox.pending,
    outboxFailed: hasError(status, 'outbox') ? null : status.outbox.failed,
    dlqOpen: hasError(status, 'deadLetters') ? null : status.deadLetters.open,
    kafkaLagTotal: status.kafka.available
      ? status.kafka.groups.reduce((sum, g) => sum + g.totalLag, 0)
      : null,
    mailQueued:
      status.mail && typeof status.mail.queue?.waiting === 'number'
        ? status.mail.queue.waiting
        : null,
    latency,
  };
}

/**
 * Pure: server-minus-client clock offset of a successful poll (0 when the
 * snapshot time is unusable). Error samples are placed on the server clock
 * with it, so successes and gaps share one time axis.
 */
export function clockOffsetMs(status: OpsStatus, receivedAtClientMs: number): number {
  const server = Date.parse(status.collectedAt);
  if (!Number.isFinite(server) || !Number.isFinite(receivedAtClientMs)) return 0;
  return server - receivedAtClientMs;
}

/** Pure: a gap sample for a failed poll (`t` already on the sample clock). */
export function errorSample(t: number): LiveSample {
  return {
    t,
    id: `error:${t}`,
    liveActive: null,
    capacity: null,
    outboxPending: null,
    outboxFailed: null,
    dlqOpen: null,
    kafkaLagTotal: null,
    mailQueued: null,
    latency: emptyLatency(),
  };
}

/**
 * Pure ring-buffer append: ignores a sample already present (several pages
 * observe the same poll), keeps time order, drops samples older than 30 min
 * relative to the newest one and keeps at most 120.
 */
export function appendSample(samples: LiveSample[], sample: LiveSample): LiveSample[] {
  if (samples.some((s) => s.id === sample.id)) return samples;
  const next = [...samples, sample].sort((a, b) => a.t - b.t);
  const newest = next[next.length - 1].t;
  const fresh = next.filter((s) => newest - s.t <= LIVE_WINDOW_MS);
  return fresh.slice(-LIVE_MAX_SAMPLES);
}

interface OpsLiveState {
  samples: LiveSample[];
  /** Server − client clock (ms) from the last successful poll; 0 before any. */
  clockOffsetMs: number;
  append: (sample: LiveSample) => void;
  setClockOffset: (offsetMs: number) => void;
  reset: () => void;
}

/** Survives SPA navigation between monitor pages; lost on reload (by design). */
export const useOpsLiveStore = create<OpsLiveState>((set) => ({
  samples: [],
  clockOffsetMs: 0,
  append: (sample) => set((state) => ({ samples: appendSample(state.samples, sample) })),
  setClockOffset: (offsetMs) => set({ clockOffsetMs: offsetMs }),
  reset: () => set({ samples: [], clockOffsetMs: 0 }),
}));
