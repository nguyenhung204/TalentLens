import { describe, it, expect } from 'vitest';
import { buildIncidents } from '@/features/admin/incidents';
import { healthyStatus, postgresDownStatus } from './admin-ops-fixture';

describe('buildIncidents', () => {
  it('a healthy system has no incidents', () => {
    expect(buildIncidents(healthyStatus())).toEqual([]);
  });

  it('postgres down: one DB incident linking to infrastructure, no per-section noise (AC3.1)', () => {
    const incidents = buildIncidents(postgresDownStatus());
    expect(incidents).toEqual([
      {
        key: 'dep-postgres',
        level: 'error',
        messageKey: 'adminConsole.incident.postgres',
        href: '/admin/monitor/infrastructure',
      },
    ]);
  });

  it('kafka down links to infrastructure; heavy lag links to pipeline', () => {
    const base = healthyStatus();
    const down = buildIncidents({
      ...base,
      dependencies: { ...base.dependencies, kafka: { status: 'down', error: 'x', latencyMs: 2000 } },
    });
    expect(down[0]).toMatchObject({ key: 'dep-kafka', level: 'error', href: '/admin/monitor/infrastructure' });

    const lag = buildIncidents({
      ...base,
      kafka: {
        available: true,
        collectedAt: base.collectedAt,
        groups: [{ groupId: 'g', totalLag: 5000, topics: [] }],
      },
    });
    expect(lag).toEqual([
      expect.objectContaining({ key: 'kafka-lag', level: 'error', href: '/admin/monitor/pipeline', params: { lag: 5000 } }),
    ]);
  });

  it('orders errors before warnings and links each item to where it is handled', () => {
    const incidents = buildIncidents(
      healthyStatus({
        deadLetters: { open: 3, byTopic: [] },
        outbox: { pending: 0, failed: 2, oldestPendingAt: null },
        pipeline24h: { evaluating: 0, evaluationFailed: 0, integrityMissing: 1 },
        mail: { queue: { waiting: 0, failed: 4 }, workerOnline: false },
        workers: {
          aiService: { status: 'up' },
          workflowService: { status: 'up' },
          mailWorker: { status: 'down' },
          richMediaWorker: { status: 'down' },
          integrityWorker: { status: 'up' },
        },
      }),
    );
    const levels = incidents.map((i) => i.level);
    expect(levels.indexOf('warn')).toBeGreaterThan(levels.lastIndexOf('error'));
    const byKey = Object.fromEntries(incidents.map((i) => [i.key, i.href]));
    expect(byKey).toMatchObject({
      'worker-mailWorker': '/admin/monitor/mail',
      'worker-richMediaWorker': '/admin/monitor/infrastructure',
      'outbox-failed': '/admin/incidents/outbox',
      'dlq-open': '/admin/incidents/dead-letters',
      integrity: '/admin/monitor/sessions',
      'mail-queue': '/admin/monitor/mail',
    });
  });

  it('capacity: warn at 80 %, error when full, nothing when unlimited', () => {
    const at = (active: number, capacity: number) =>
      buildIncidents(healthyStatus({ liveSessions: { active, capacity, mode: 'enforce' } }));
    expect(at(8, 10)[0]).toMatchObject({ key: 'live-capacity', level: 'warn' });
    expect(at(10, 10)[0]).toMatchObject({ key: 'live-capacity', level: 'error' });
    expect(at(50, 0)).toEqual([]);
  });

  it('a failed DB section without a postgres outage is a warning', () => {
    const incidents = buildIncidents(healthyStatus({ errors: ['outbox'] }));
    expect(incidents).toEqual([
      expect.objectContaining({ key: 'section-outbox', level: 'warn', params: { section: 'outbox' } }),
    ]);
  });
});
