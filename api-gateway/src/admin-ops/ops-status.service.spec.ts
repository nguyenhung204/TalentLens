import {
  OpsStatusService,
  WORKER_HEARTBEAT_STALE_SECONDS,
  heartbeatState,
} from './ops-status.service';

describe('heartbeatState', () => {
  const seen = '2026-10-18T10:00:00.000Z';

  it('is unknown when the worker never reported', () => {
    expect(heartbeatState(undefined)).toEqual({
      status: 'unknown',
      detail: 'no_heartbeat',
    });
  });

  it('is up while the heartbeat is fresh', () => {
    expect(
      heartbeatState({
        worker_name: 'rich-media-worker',
        host: 'h1',
        last_seen_at: seen,
        age_seconds: 14,
      }),
    ).toEqual({ status: 'up', lastSeenAt: seen });
  });

  it('is down (lost connection) once older than the stale threshold', () => {
    expect(
      heartbeatState({
        worker_name: 'integrity-worker',
        host: 'h1',
        last_seen_at: seen,
        age_seconds: String(WORKER_HEARTBEAT_STALE_SECONDS + 1),
      }),
    ).toEqual({ status: 'down', detail: 'heartbeat_stale', lastSeenAt: seen });
  });
});

describe('OpsStatusService workers', () => {
  function build(heartbeatQuery: () => Promise<unknown>) {
    const query = jest.fn((sql: string) => {
      if (sql.includes('FROM worker_heartbeats')) return heartbeatQuery();
      return Promise.resolve({ rows: [] });
    });
    const service = new OpsStatusService(
      { query } as never,
      {} as never,
      { check: jest.fn().mockResolvedValue({ ai: { status: 'up' } }) } as never,
      {
        snapshot: jest.fn().mockResolvedValue({
          available: true,
          groups: [],
          collectedAt: '',
        }),
      } as never,
      { monitor: jest.fn().mockResolvedValue(null) } as never,
    );
    return { service, query };
  }

  it('reads worker_heartbeats for the rich-media and integrity workers', async () => {
    const { service, query } = build(() =>
      Promise.resolve({
        rows: [
          {
            worker_name: 'rich-media-worker',
            host: 'a',
            last_seen_at: '2026-10-18T10:00:00.000Z',
            age_seconds: 3,
          },
          {
            worker_name: 'integrity-worker',
            host: 'b',
            last_seen_at: '2026-10-18T09:00:00.000Z',
            age_seconds: 3600,
          },
        ],
      }),
    );

    const status = await service.status();

    expect(status.workers.richMediaWorker.status).toBe('up');
    expect(status.workers.integrityWorker).toMatchObject({
      status: 'down',
      detail: 'heartbeat_stale',
    });
    const call = query.mock.calls.find(([sql]) =>
      String(sql).includes('worker_heartbeats'),
    ) as unknown as [string, unknown[]];
    expect(call[1]).toEqual([['rich-media-worker', 'integrity-worker']]);
  });

  it('shows workers unknown (not failing the page) when the table is unavailable', async () => {
    const { service } = build(() =>
      Promise.reject(new Error('relation "worker_heartbeats" does not exist')),
    );

    const status = await service.status();

    expect(status.workers.richMediaWorker).toEqual({
      status: 'unknown',
      detail: 'heartbeat_unavailable',
    });
    expect(status.errors).toContain('workerHeartbeats');
  });
});

describe('OpsStatusService liveSessions', () => {
  it('counts live seats with the admission predicate (age cap included)', async () => {
    const query = jest.fn((sql: string) => {
      if (sql.includes('FROM interview_sessions') && sql.includes('COUNT(*)'))
        return Promise.resolve({ rows: [{ live: 2 }] });
      return Promise.resolve({ rows: [] });
    });
    const service = new OpsStatusService(
      { query } as never,
      {} as never,
      { check: jest.fn().mockResolvedValue({}) } as never,
      {
        snapshot: jest.fn().mockResolvedValue({
          available: true,
          groups: [],
          collectedAt: '',
        }),
      } as never,
      { monitor: jest.fn().mockResolvedValue(null) } as never,
    );

    const status = await service.status();

    expect(status.liveSessions.active).toBe(2);
    const call = query.mock.calls.find(
      ([sql]) =>
        String(sql).includes('FROM interview_sessions') &&
        String(sql).includes('make_interval'),
    ) as unknown as [string, unknown[]];
    expect(call).toBeDefined();
    expect(call[0]).toMatch(/status = 'starting'\s+OR/);
    // [aged statuses, no excluded session, default 180-minute age cap]
    expect(call[1]).toEqual([['interviewing', 'paused'], null, 180]);
  });
});
