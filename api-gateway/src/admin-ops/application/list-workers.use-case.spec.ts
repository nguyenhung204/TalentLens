import { ListWorkersUseCase } from './list-workers.use-case';

const seen = '2026-11-08T03:00:00.000Z';

function setup(
  heartbeats: unknown[] | Error = [],
  mail: unknown[] | Error = [],
) {
  const opsRepo = {
    listAllWorkerHeartbeats: jest.fn(() =>
      heartbeats instanceof Error
        ? Promise.reject(heartbeats)
        : Promise.resolve(heartbeats),
    ),
    listMailWorkerHeartbeats: jest.fn(() =>
      mail instanceof Error ? Promise.reject(mail) : Promise.resolve(mail),
    ),
  };
  const deps = {
    checkOne: jest.fn((name: string) =>
      Promise.resolve(
        name === 'ai'
          ? { status: 'up', latencyMs: 12 }
          : { status: 'down', error: 'timeout', latencyMs: 2000 },
      ),
    ),
  };
  return new ListWorkersUseCase(opsRepo as never, deps as never);
}

describe('ListWorkersUseCase (AC2.8)', () => {
  it('lists heartbeat + mail rows; 61 s old is down, 10 s old is up', async () => {
    const useCase = setup(
      [
        {
          worker_name: 'rich-media-worker',
          host: 'h1',
          last_seen_at: seen,
          age_seconds: 10,
          meta: { v: 1 },
        },
        {
          worker_name: 'integrity-worker',
          host: 'h2',
          last_seen_at: seen,
          age_seconds: '61',
          meta: {},
        },
      ],
      [
        {
          worker_name: 'mail-1',
          host: null,
          last_seen_at: seen,
          age_seconds: 3,
          meta: { email: 'a@b.c' },
        },
      ],
    );
    const { items } = await useCase.execute();
    expect(items.slice(0, 3)).toEqual([
      {
        name: 'rich-media-worker',
        kind: 'heartbeat',
        host: 'h1',
        lastSeenAt: seen,
        ageSeconds: 10,
        status: 'up',
        meta: { v: 1 },
      },
      {
        name: 'integrity-worker',
        kind: 'heartbeat',
        host: 'h2',
        lastSeenAt: seen,
        ageSeconds: 61,
        status: 'down',
        meta: {},
      },
      {
        name: 'mail-1',
        kind: 'mail',
        host: null,
        lastSeenAt: seen,
        ageSeconds: 3,
        status: 'up',
        meta: { email: '[redacted]' },
      },
    ]);
    expect(items.slice(3).map((i) => [i.name, i.kind, i.status])).toEqual([
      ['ai-service', 'probe', 'up'],
      ['workflow-service', 'probe', 'down'],
    ]);
  });

  it('a failing heartbeat source does not fail the list', async () => {
    const useCase = setup(new Error('db down'), new Error('db down'));
    const { items } = await useCase.execute();
    expect(items.map((i) => i.kind)).toEqual(['probe', 'probe']);
  });
});
