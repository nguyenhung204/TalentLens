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

function buildService(overrides: {
  opsRepo?: Record<string, jest.Mock>;
  liveSessions?: Record<string, jest.Mock>;
  deps?: unknown;
}) {
  const opsRepo = {
    findWorkerHeartbeats: jest.fn().mockResolvedValue([]),
    countRichMediaJobsByStatus: jest.fn().mockResolvedValue([]),
    pipelineCounts24h: jest.fn().mockResolvedValue(undefined),
    ...overrides.opsRepo,
  };
  const liveSessions = {
    countLive: jest.fn().mockResolvedValue(0),
    ...overrides.liveSessions,
  };
  const service = new OpsStatusService(
    opsRepo as never,
    { backlog: jest.fn().mockResolvedValue(undefined) } as never,
    { countOpenByTopic: jest.fn().mockResolvedValue([]) } as never,
    liveSessions as never,
    {} as never,
    (overrides.deps ?? {
      check: jest.fn().mockResolvedValue({ ai: { status: 'up' } }),
    }) as never,
    {
      snapshot: jest.fn().mockResolvedValue({
        available: true,
        groups: [],
        collectedAt: '',
      }),
    } as never,
    { monitor: jest.fn().mockResolvedValue(null) } as never,
  );
  return { service, opsRepo, liveSessions };
}

describe('OpsStatusService workers', () => {
  it('reads worker_heartbeats for the rich-media and integrity workers', async () => {
    const { service, opsRepo } = buildService({
      opsRepo: {
        findWorkerHeartbeats: jest.fn().mockResolvedValue([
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
        ]),
      },
    });

    const status = await service.status();

    expect(status.workers.richMediaWorker.status).toBe('up');
    expect(status.workers.integrityWorker).toMatchObject({
      status: 'down',
      detail: 'heartbeat_stale',
    });
    expect(opsRepo.findWorkerHeartbeats).toHaveBeenCalledWith([
      'rich-media-worker',
      'integrity-worker',
    ]);
  });

  it('shows workers unknown (not failing the page) when the table is unavailable', async () => {
    const { service } = buildService({
      opsRepo: {
        findWorkerHeartbeats: jest
          .fn()
          .mockRejectedValue(
            new Error('relation "worker_heartbeats" does not exist'),
          ),
      },
    });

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
    const { service, liveSessions } = buildService({
      liveSessions: { countLive: jest.fn().mockResolvedValue(2) },
      deps: { check: jest.fn().mockResolvedValue({}) },
    });

    const status = await service.status();

    expect(status.liveSessions.active).toBe(2);
    // Default 180-minute abandoned-seat age cap, no excluded session.
    expect(liveSessions.countLive).toHaveBeenCalledWith(180, {});
  });
});
