import { LiveSessionRepository } from './live-session.repository';
import { DatabaseService } from '../database.service';

describe('LiveSessionRepository', () => {
  const query = jest.fn();
  const repository = new LiveSessionRepository({
    query,
  } as unknown as DatabaseService);

  beforeEach(() => {
    query.mockReset();
  });

  it('takes the transaction-scoped advisory lock on the caller client', async () => {
    const client = { query: jest.fn().mockResolvedValue({ rows: [] }) };
    await repository.acquireAdmissionLock(client as never, 724301030);
    expect(client.query).toHaveBeenCalledWith(
      'SELECT pg_advisory_xact_lock($1)',
      [724301030],
    );
  });

  it('counts live seats with the age cap on aged states only, never on starting', async () => {
    query.mockResolvedValue({ rows: [{ live: 2 }] });

    await expect(repository.countLive(180)).resolves.toBe(2);

    const [sql, params] = query.mock.calls[0] as [string, unknown[]];
    // A 'starting' row has no live timestamp (started_at may be an old
    // invite anchor), so it must hold a seat without the age filter.
    expect(sql).toMatch(/status = 'starting'\s+OR/);
    expect(sql).toContain('make_interval');
    // [aged statuses, no excluded session, age cap]
    expect(params).toEqual([['interviewing', 'paused'], null, 180]);
  });

  it('counts on the admission transaction client and excludes the session itself', async () => {
    const client = {
      query: jest.fn().mockResolvedValue({ rows: [{ live: '29' }] }),
    };

    await expect(
      repository.countLive(180, {
        excludeSessionId: 'session-31',
        client: client as never,
      }),
    ).resolves.toBe(29);

    expect(client.query.mock.calls[0][1]).toEqual([
      ['interviewing', 'paused'],
      'session-31',
      180,
    ]);
    expect(query).not.toHaveBeenCalled();
  });

  it('moves created/system_failed to starting guarded by owner', async () => {
    const client = {
      query: jest.fn().mockResolvedValue({ rows: [{ id: 'session-31' }] }),
    };
    await expect(
      repository.beginStart(client as never, 'session-31', 'user-1'),
    ).resolves.toEqual({ id: 'session-31' });
    const [sql, params] = client.query.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain("status IN ('created', 'system_failed')");
    expect(params).toEqual(['session-31', 'user-1']);
  });

  it('returns null when the guarded transition lost a race', async () => {
    const client = { query: jest.fn().mockResolvedValue({ rows: [] }) };
    await expect(
      repository.beginStart(client as never, 's', 'u'),
    ).resolves.toBeNull();
  });
});
