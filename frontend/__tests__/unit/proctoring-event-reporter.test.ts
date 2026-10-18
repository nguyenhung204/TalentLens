import { describe, expect, it, vi } from 'vitest';
import { ProctorApiError } from '@/lib/proctoring/api';
import { PROCTOR_BATCH_MAX, ProctorEventReporter } from '@/lib/proctoring/event-reporter';
import type { ProctorEventBatch } from '@/lib/proctoring/types';

vi.mock('@/lib/api-client', () => ({
  apiFetch: vi.fn(),
  apiJson: vi.fn(),
  apiRequest: vi.fn(),
}));

function setup(sendImpl?: (batch: ProctorEventBatch, keepalive: boolean) => Promise<void>) {
  let wall = 1_000_000;
  let elapsed: number | null = 10_000;
  let ids = 0;
  const timers: Array<{ fn: () => void; ms: number }> = [];
  const sent: Array<{ batch: ProctorEventBatch; keepalive: boolean }> = [];
  const send = vi.fn(async (_sid: string, batch: ProctorEventBatch, o: { keepalive?: boolean }) => {
    sent.push({ batch: JSON.parse(JSON.stringify(batch)), keepalive: !!o.keepalive });
    if (sendImpl) await sendImpl(batch, !!o.keepalive);
  });
  const reporter = new ProctorEventReporter({
    sessionId: 's-1',
    getElapsedMs: () => elapsed,
    send,
    now: () => wall,
    newId: () => `id-${++ids}`,
    schedule: (fn, ms) => {
      const t = { fn, ms };
      timers.push(t);
      return t;
    },
    cancel: (h) => {
      const i = timers.indexOf(h as (typeof timers)[number]);
      if (i >= 0) timers.splice(i, 1);
    },
  });
  return {
    reporter,
    send,
    sent,
    timers,
    advance: (ms: number) => {
      wall += ms;
      if (elapsed !== null) elapsed += ms;
    },
    setElapsed: (v: number | null) => {
      elapsed = v;
    },
    get wall() {
      return wall;
    },
  };
}

describe('ProctorEventReporter', () => {
  it('maps wall time to the recording clock and sends recordingStartedAt', async () => {
    const env = setup();
    env.reporter.begin('face_missing', { atWallMs: env.wall - 5_000, questionIndex: 2 });
    await env.reporter.flush();
    const { batch } = env.sent[0];
    expect(batch.recordingStartedAt).toBe(new Date(1_000_000 - 10_000).toISOString());
    expect(batch.events[0]).toMatchObject({
      clientEventId: 'id-1',
      type: 'face_missing',
      severity: 'warning',
      startedAtMs: 5_000,
      questionIndex: 2,
      occurredAt: new Date(1_000_000 - 5_000).toISOString(),
    });
    expect(batch.events[0].endedAtMs).toBeUndefined();
  });

  it('episode end re-sends the same clientEventId with endedAtMs (idempotent upsert)', async () => {
    const env = setup();
    const id = env.reporter.begin('multiple_faces');
    await env.reporter.flush();
    env.advance(3_000);
    env.reporter.end(id);
    await env.reporter.flush();
    expect(env.sent).toHaveLength(2);
    expect(env.sent[1].batch.events[0]).toMatchObject({
      clientEventId: id,
      severity: 'critical',
      startedAtMs: 10_000,
      endedAtMs: 13_000,
    });
  });

  it('retries a failed batch with backoff, keeping the same ids', async () => {
    let fail = true;
    const env = setup(async () => {
      if (fail) throw new ProctorApiError('down', 503);
    });
    env.reporter.instant('copy_paste');
    await env.reporter.flush();
    expect(env.reporter.pendingCount).toBe(1);
    const retry = env.timers.at(-1);
    expect(retry?.ms).toBe(1_000);
    fail = false;
    retry?.fn();
    await vi.waitFor(() => expect(env.reporter.pendingCount).toBe(0));
    expect(env.sent.map((s) => s.batch.events[0].clientEventId)).toEqual(['id-1', 'id-1']);
  });

  it('drops a batch the server rejects permanently (400)', async () => {
    const env = setup(async () => {
      throw new ProctorApiError('bad', 400);
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    env.reporter.instant('copy_paste');
    await env.reporter.flush();
    expect(env.reporter.pendingCount).toBe(0);
    warn.mockRestore();
  });

  it('splits into batches of at most 50 events', async () => {
    const env = setup();
    for (let i = 0; i < PROCTOR_BATCH_MAX + 7; i += 1) env.reporter.instant('copy_paste');
    await env.reporter.flush();
    expect(env.sent.map((s) => s.batch.events.length)).toEqual([PROCTOR_BATCH_MAX, 7]);
  });

  it('keeps an event dirty when it changed while the request was in flight', async () => {
    let release: () => void = () => undefined;
    const env = setup(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    const id = env.reporter.begin('tab_hidden');
    const inFlight = env.reporter.flush();
    env.advance(1_000);
    env.reporter.end(id);
    release();
    await inFlight;
    expect(env.reporter.pendingCount).toBe(1);
  });

  it('pagehide closes open episodes and sends with keepalive', () => {
    const env = setup();
    env.reporter.begin('window_blur');
    env.advance(4_000);
    env.reporter.flushOnPageHide();
    expect(env.sent).toHaveLength(1);
    expect(env.sent[0].keepalive).toBe(true);
    expect(env.sent[0].batch.events[0].endedAtMs).toBe(14_000);
    expect(env.reporter.openCount).toBe(0);
  });

  it('instantOnce reports a capture flag only once per session', async () => {
    const env = setup();
    env.reporter.instantOnce('capture_flag', 'fullscreen_unavailable', { meta: { flag: 'fullscreen_unavailable' } });
    env.reporter.instantOnce('capture_flag', 'fullscreen_unavailable', { meta: { flag: 'fullscreen_unavailable' } });
    await env.reporter.flush();
    expect(env.sent[0].batch.events).toHaveLength(1);
    expect(env.sent[0].batch.events[0].clientEventId).toBe('capture_flag:fullscreen_unavailable');
  });

  it('attaches evidence after the episode was already sent', async () => {
    const env = setup();
    const id = env.reporter.instant('face_missing');
    await env.reporter.flush();
    env.reporter.attachEvidence(id, 'sessions/s-1/proctor_snapshot/a.jpg');
    await env.reporter.flush();
    expect(env.sent[1].batch.events[0]).toMatchObject({
      clientEventId: id,
      evidenceObjectKey: 'sessions/s-1/proctor_snapshot/a.jpg',
    });
  });

  it('uses 0 before the recording clock exists', async () => {
    const env = setup();
    env.setElapsed(null);
    env.reporter.instant('capture_flag');
    await env.reporter.flush();
    expect(env.sent[0].batch.events[0].startedAtMs).toBe(0);
    expect(env.sent[0].batch.recordingStartedAt).toBeUndefined();
  });
});
