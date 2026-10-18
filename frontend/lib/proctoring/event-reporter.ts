import { postProctorEvents, ProctorApiError } from './api';
import {
  PROCTOR_SEVERITY,
  type ProctorEventBatch,
  type ProctorEventOptions,
  type ProctorEventPayload,
  type ProctorEventSink,
  type ProctorEventType,
} from './types';

/** P3 limit. */
export const PROCTOR_BATCH_MAX = 50;
const DEFAULT_FLUSH_DELAY_MS = 2_000;
const RETRY_BASE_MS = 1_000;
const RETRY_MAX_MS = 30_000;
/** Bound memory if the API is down for the whole interview. */
const MAX_PENDING_EVENTS = 500;
/** Sent events remembered so late evidence can still be attached. */
const MAX_KEPT_EVENTS = 1_000;

type SendFn = (
  sessionId: string,
  batch: ProctorEventBatch,
  options: { keepalive?: boolean },
) => Promise<void>;

export interface ProctorEventReporterOptions {
  sessionId: string;
  /** Recording clock (ms since camera MediaRecorder start, pauses excluded). */
  getElapsedMs: () => number | null;
  send?: SendFn;
  now?: () => number;
  newId?: () => string;
  flushDelayMs?: number;
  schedule?: (fn: () => void, ms: number) => unknown;
  cancel?: (handle: unknown) => void;
}

function defaultId(): string {
  const c = (globalThis as { crypto?: Crypto }).crypto;
  if (c && typeof c.randomUUID === 'function') return c.randomUUID();
  return `pe-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/** 4xx other than timeout/rate-limit will never succeed on retry. */
function isPermanent(error: unknown): boolean {
  if (!(error instanceof ProctorApiError)) return false;
  return error.status >= 400 && error.status < 500 && error.status !== 408 && error.status !== 429;
}

/**
 * Batches proctoring episodes to P3. Every event keeps one `clientEventId`
 * for its whole life, so the open event (sent early, survives a crash) and
 * its later end update are the same row server-side (idempotent upsert).
 */
export class ProctorEventReporter implements ProctorEventSink {
  private readonly events = new Map<string, ProctorEventPayload>();
  private readonly versions = new Map<string, number>();
  private readonly dirty = new Set<string>();
  private readonly open = new Set<string>();
  private recordingStartedAt: string | undefined;
  private timer: unknown = null;
  private inFlight: Promise<void> | null = null;
  private flushAgain = false;
  private failures = 0;
  private disposed = false;

  private getElapsedMs: () => number | null;
  private readonly send: SendFn;
  private readonly now: () => number;
  private readonly newId: () => string;
  private readonly flushDelayMs: number;
  private readonly schedule: (fn: () => void, ms: number) => unknown;
  private readonly cancel: (handle: unknown) => void;

  constructor(private readonly options: ProctorEventReporterOptions) {
    this.getElapsedMs = options.getElapsedMs;
    this.send = options.send ?? postProctorEvents;
    this.now = options.now ?? Date.now;
    this.newId = options.newId ?? defaultId;
    this.flushDelayMs = options.flushDelayMs ?? DEFAULT_FLUSH_DELAY_MS;
    this.schedule = options.schedule ?? ((fn, ms) => setTimeout(fn, ms));
    this.cancel = options.cancel ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
  }

  /** Swap the recording clock source (React passes a fresh callback). */
  setElapsedSource(getElapsedMs: () => number | null): void {
    this.getElapsedMs = getElapsedMs;
  }

  get pendingCount(): number {
    return this.dirty.size;
  }

  get openCount(): number {
    return this.open.size;
  }

  begin(type: ProctorEventType, options: ProctorEventOptions = {}): string {
    return this.create(this.newId(), type, options);
  }

  /** Same as begin+end at one instant (copy_paste, capture_flag). */
  instant(type: ProctorEventType, options: ProctorEventOptions = {}): string {
    const id = this.begin(type, options);
    this.end(id, { atWallMs: options.atWallMs });
    return id;
  }

  /** Instant event with a deterministic id: reported at most once per session, even across retries. */
  instantOnce(type: ProctorEventType, key: string, options: ProctorEventOptions = {}): string {
    const id = `${type}:${key}`;
    if (this.versions.has(id)) return id;
    this.create(id, type, options);
    this.end(id, { atWallMs: options.atWallMs });
    return id;
  }

  end(clientEventId: string, options: { atWallMs?: number; meta?: Record<string, unknown> } = {}): void {
    const event = this.events.get(clientEventId);
    if (!event || !this.open.has(clientEventId)) return;
    const endedAtMs = Math.max(event.startedAtMs, this.toElapsed(options.atWallMs));
    this.events.set(clientEventId, {
      ...event,
      endedAtMs,
      meta: options.meta ? { ...(event.meta ?? {}), ...options.meta } : event.meta,
    });
    this.open.delete(clientEventId);
    this.markDirty(clientEventId);
  }

  attachEvidence(clientEventId: string, evidenceObjectKey: string): void {
    const event = this.events.get(clientEventId);
    if (!event) return;
    this.events.set(clientEventId, { ...event, evidenceObjectKey });
    this.markDirty(clientEventId);
  }

  /** Close every open episode (pause, unmount, page hide). */
  closeOpen(atWallMs: number = this.now()): void {
    for (const id of [...this.open]) this.end(id, { atWallMs });
  }

  /** Send everything pending now. Resolves when this round is done (never rejects). */
  flush(): Promise<void> {
    if (this.timer !== null) {
      this.cancel(this.timer);
      this.timer = null;
    }
    if (this.inFlight) {
      this.flushAgain = true;
      return this.inFlight;
    }
    if (this.dirty.size === 0) return Promise.resolve();
    this.inFlight = this.sendDirty(false).finally(() => {
      this.inFlight = null;
      if (this.flushAgain && !this.disposed) {
        this.flushAgain = false;
        if (this.dirty.size > 0) this.scheduleFlush(0);
      }
    });
    return this.inFlight;
  }

  /**
   * `pagehide`: close open episodes at "now" and fire the rest with
   * `keepalive`, which outlives the page. Duplicate sends are harmless (upsert).
   */
  flushOnPageHide(): void {
    this.closeOpen();
    if (this.dirty.size === 0) return;
    void this.sendDirty(true);
  }

  /** Stop timers/retries after a final flush. `activate()` undoes it (React StrictMode re-mount). */
  dispose(): void {
    this.closeOpen();
    void this.flush();
    this.disposed = true;
  }

  activate(): void {
    this.disposed = false;
    if (this.dirty.size > 0) this.scheduleFlush(this.flushDelayMs);
  }

  private create(id: string, type: ProctorEventType, options: ProctorEventOptions): string {
    const atWall = options.atWallMs ?? this.now();
    const payload: ProctorEventPayload = {
      clientEventId: id,
      type,
      severity: PROCTOR_SEVERITY[type],
      startedAtMs: this.toElapsed(atWall),
      occurredAt: new Date(atWall).toISOString(),
    };
    if (options.questionIndex !== undefined) payload.questionIndex = options.questionIndex;
    if (options.meta) payload.meta = options.meta;
    this.events.set(id, payload);
    this.open.add(id);
    this.markDirty(id);
    return id;
  }

  private toElapsed(atWallMs: number | undefined): number {
    const now = this.now();
    const elapsed = this.getElapsedMs();
    if (elapsed === null || !Number.isFinite(elapsed)) return 0;
    if (this.recordingStartedAt === undefined) {
      this.recordingStartedAt = new Date(now - elapsed).toISOString();
    }
    const lag = atWallMs === undefined ? 0 : Math.max(0, now - atWallMs);
    return Math.max(0, Math.round(elapsed - lag));
  }

  private markDirty(id: string): void {
    this.versions.set(id, (this.versions.get(id) ?? 0) + 1);
    this.dirty.add(id);
    this.evictOverflow();
    if (!this.disposed) this.scheduleFlush(this.flushDelayMs);
  }

  private evictOverflow(): void {
    if (this.dirty.size <= MAX_PENDING_EVENTS) return;
    for (const id of this.dirty) {
      if (this.dirty.size <= MAX_PENDING_EVENTS) break;
      if (this.open.has(id)) continue;
      this.dirty.delete(id);
      this.events.delete(id);
    }
  }

  private scheduleFlush(ms: number): void {
    if (this.timer !== null || this.disposed) return;
    this.timer = this.schedule(() => {
      this.timer = null;
      void this.flush();
    }, ms);
  }

  private async sendDirty(keepalive: boolean): Promise<void> {
    const ids = [...this.dirty];
    let retry = false;
    for (let i = 0; i < ids.length; i += PROCTOR_BATCH_MAX) {
      const slice = ids.slice(i, i + PROCTOR_BATCH_MAX).filter((id) => this.events.has(id));
      if (slice.length === 0) continue;
      const sentVersions = slice.map((id) => this.versions.get(id));
      const batch: ProctorEventBatch = {
        events: slice.map((id) => this.events.get(id) as ProctorEventPayload),
      };
      if (this.recordingStartedAt) batch.recordingStartedAt = this.recordingStartedAt;
      try {
        await this.send(this.options.sessionId, batch, { keepalive });
        slice.forEach((id, k) => this.settle(id, sentVersions[k]));
        this.failures = 0;
      } catch (error) {
        if (isPermanent(error)) {
          console.warn('[proctoring] events rejected by server, dropping batch', error);
          slice.forEach((id, k) => this.settle(id, sentVersions[k]));
          continue;
        }
        retry = true;
        break;
      }
    }
    if (retry && !keepalive && !this.disposed) {
      this.failures += 1;
      this.scheduleFlush(Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** (this.failures - 1)));
    }
  }

  /**
   * Mark sent unless it changed while in flight. Closed events are kept (a
   * snapshot upload may attach evidence after the episode was sent); only the
   * oldest clean ones are forgotten past the cap.
   */
  private settle(id: string, sentVersion: number | undefined): void {
    if (this.versions.get(id) !== sentVersion) return;
    this.dirty.delete(id);
    if (this.events.size <= MAX_KEPT_EVENTS) return;
    for (const key of this.events.keys()) {
      if (this.events.size <= MAX_KEPT_EVENTS) break;
      if (!this.open.has(key) && !this.dirty.has(key)) this.events.delete(key);
    }
  }
}
