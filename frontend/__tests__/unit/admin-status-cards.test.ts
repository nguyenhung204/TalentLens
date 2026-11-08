import { describe, expect, it } from 'vitest';
import {
  KAFKA_LAG_ERROR,
  KAFKA_LAG_WARN,
  buildStatusCards,
} from '@/features/admin/status-cards';
import type { OpsStatus } from '@/features/admin/types';

function healthy(): OpsStatus {
  return {
    collectedAt: '2026-10-18T10:00:00.000Z',
    dependencies: {
      postgres: { status: 'up' },
      redis: { status: 'up' },
      kafka: { status: 'up' },
      temporal: { status: 'up' },
      ai: { status: 'up' },
    },
    workers: {
      aiService: { status: 'up' },
      workflowService: { status: 'up' },
      mailWorker: { status: 'up' },
      richMediaWorker: { status: 'up' },
      integrityWorker: { status: 'up' },
    },
    kafka: { available: true, groups: [{ groupId: 'g1', totalLag: 0, topics: [] }], collectedAt: '' },
    liveSessions: { active: 2, capacity: 30, mode: 'warn' },
    richMedia: { pending: 0, processing: 0, retry_wait: 0, ready: 5, failed: 0 },
    outbox: { pending: 0, failed: 0, oldestPendingAt: null },
    deadLetters: { open: 0, byTopic: [] },
    mail: { queue: { waiting: 0, active: 0, delayed: 0, failed: 0 }, workerOnline: true },
    pipeline24h: { evaluating: 0, evaluationFailed: 0, integrityMissing: 0 },
    errors: [],
  };
}

const level = (status: OpsStatus, key: string) =>
  buildStatusCards(status).find((c) => c.key === key)?.level;

describe('buildStatusCards', () => {
  it('is all green for a healthy system, with no hints', () => {
    const cards = buildStatusCards(healthy());
    expect(cards.map((c) => c.level)).toEqual(cards.map(() => 'ok'));
    expect(cards.every((c) => c.hintKey === undefined)).toBe(true);
  });

  it('turns infrastructure red when a dependency is down and names it', () => {
    const s = healthy();
    s.dependencies.redis = { status: 'down', error: 'ECONNREFUSED' };
    const infra = buildStatusCards(s).find((c) => c.key === 'infra')!;
    expect(infra.level).toBe('error');
    expect(infra.summaryParams).toMatchObject({ names: 'redis' });
    expect(infra.hintKey).toBe('admin.status.infra.hint');
  });

  it('maps Kafka lag to yellow / red with the "check ai-service" hint', () => {
    const s = healthy();
    s.kafka.groups = [{ groupId: 'ai', totalLag: KAFKA_LAG_WARN, topics: [] }];
    expect(level(s, 'kafka')).toBe('warn');
    s.kafka.groups = [{ groupId: 'ai', totalLag: KAFKA_LAG_ERROR, topics: [] }];
    const card = buildStatusCards(s).find((c) => c.key === 'kafka')!;
    expect(card.level).toBe('error');
    expect(card.hintKey).toBe('admin.status.kafka.hint');
    expect(card.summaryParams).toMatchObject({ group: 'ai', lag: KAFKA_LAG_ERROR });
  });

  it('shows Kafka as unknown (grey) when lag could not be collected', () => {
    const s = healthy();
    s.kafka = { available: false, error: 'timeout', groups: [], collectedAt: '' };
    expect(level(s, 'kafka')).toBe('unknown');
  });

  it('links the DLQ card and warns while events are open', () => {
    const s = healthy();
    s.deadLetters = { open: 3, byTopic: [{ topic: 'session.completed', count: 3 }] };
    const card = buildStatusCards(s).find((c) => c.key === 'deadLetters')!;
    expect(card.level).toBe('warn');
    expect(card.href).toBe('/admin/incidents/dead-letters');
    expect(card.summaryParams).toMatchObject({ count: 3 });
  });

  it('flags failed rich media / evaluation as red and missing integrity as yellow', () => {
    const s = healthy();
    s.pipeline24h.integrityMissing = 1;
    expect(level(s, 'pipeline')).toBe('warn');
    s.richMedia.failed = 1;
    expect(level(s, 'pipeline')).toBe('error');
  });

  it('marks the mail card red when the worker is offline', () => {
    const s = healthy();
    s.mail = { ...s.mail, workerOnline: false };
    const card = buildStatusCards(s).find((c) => c.key === 'mail')!;
    expect(card.level).toBe('error');
    expect(card.hintKey).toBe('admin.status.mail.hintOffline');
  });

  it('warns near live capacity and errors when full', () => {
    const s = healthy();
    s.liveSessions = { active: 25, capacity: 30, mode: 'enforce' };
    expect(level(s, 'live')).toBe('warn');
    s.liveSessions = { active: 30, capacity: 30, mode: 'enforce' };
    expect(level(s, 'live')).toBe('error');
  });

  it('treats capacity 0 as "no limit set": never red, unlimited label', () => {
    const s = healthy();
    s.liveSessions = { active: 46, capacity: 0, mode: 'warn' };
    const card = buildStatusCards(s).find((c) => c.key === 'live')!;
    expect(card.level).toBe('ok');
    expect(card.summaryKey).toBe('admin.status.live.unlimited');
    expect(card.hintKey).toBeUndefined();
  });

  it('turns the background-worker card red when a heartbeat goes stale', () => {
    const s = healthy();
    s.workers.integrityWorker = { status: 'down', detail: 'heartbeat_stale' };
    const card = buildStatusCards(s).find((c) => c.key === 'workers')!;
    expect(card.level).toBe('error');
    expect(card.summaryKey).toBe('admin.status.workers.down');
    expect(card.summaryParams).toMatchObject({ count: 1 });
    expect(card.hintKey).toBe('admin.status.workers.hint');
  });

  it('shows background workers grey until they ever report', () => {
    const s = healthy();
    s.workers.richMediaWorker = { status: 'unknown', detail: 'no_heartbeat' };
    s.workers.integrityWorker = { status: 'unknown', detail: 'no_heartbeat' };
    const card = buildStatusCards(s).find((c) => c.key === 'workers')!;
    expect(card.level).toBe('unknown');
    expect(card.summaryKey).toBe('admin.status.workers.unknown');
  });

  it('grey-outs a section whose probe failed server-side', () => {
    const s = healthy();
    s.errors = ['outbox'];
    expect(level(s, 'outbox')).toBe('unknown');
  });
});
