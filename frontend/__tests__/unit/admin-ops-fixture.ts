import type { OpsStatus } from '@/features/admin/types';

/** A healthy ops snapshot; tests override what they need. */
export function healthyStatus(overrides: Partial<OpsStatus> = {}): OpsStatus {
  return {
    collectedAt: '2026-11-08T03:00:00.000Z',
    dependencies: {
      postgres: { status: 'up', latencyMs: 2 },
      redis: { status: 'up', latencyMs: 1 },
      kafka: { status: 'up', latencyMs: 15 },
      temporal: { status: 'up', latencyMs: 8 },
      ai: { status: 'up', latencyMs: 9 },
    },
    workers: {
      aiService: { status: 'up' },
      workflowService: { status: 'up' },
      mailWorker: { status: 'up' },
      richMediaWorker: { status: 'up' },
      integrityWorker: { status: 'up' },
    },
    kafka: { available: true, groups: [], collectedAt: '2026-11-08T03:00:00.000Z' },
    liveSessions: { active: 1, capacity: 10, mode: 'enforce' },
    richMedia: { pending: 0, processing: 0, retry_wait: 0, ready: 3, failed: 0 },
    outbox: { pending: 0, failed: 0, oldestPendingAt: null },
    deadLetters: { open: 0, byTopic: [] },
    mail: { queue: { waiting: 0, failed: 0 }, workerOnline: true },
    pipeline24h: { evaluating: 0, evaluationFailed: 0, integrityMissing: 0 },
    errors: [],
    ...overrides,
  };
}

/** Postgres down: DB-backed sections fail and are listed in `errors`. */
export function postgresDownStatus(): OpsStatus {
  const base = healthyStatus();
  return {
    ...base,
    dependencies: { ...base.dependencies, postgres: { status: 'down', error: 'ECONNREFUSED', latencyMs: 3 } },
    errors: ['outbox', 'deadLetters', 'richMedia', 'pipeline24h', 'liveSessions', 'workerHeartbeats'],
  };
}
