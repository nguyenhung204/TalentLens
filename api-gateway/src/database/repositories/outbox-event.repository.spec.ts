import { OutboxEventRepository } from './outbox-event.repository';
import { DatabaseService } from '../database.service';

describe('OutboxEventRepository', () => {
  const query = jest.fn();
  const repository = new OutboxEventRepository({
    query,
  } as unknown as DatabaseService);

  beforeEach(() => {
    query.mockReset();
  });

  it('inserts an event on the caller transaction client and returns its id', async () => {
    const client = {
      query: jest.fn().mockResolvedValue({ rows: [{ id: 'evt-1' }] }),
    };
    const id = await repository.insert(client as never, {
      aggregateType: 'session',
      aggregateId: 'a-1',
      eventType: 'session.created',
      topic: 'session.created',
      payload: { nested: { data: [1, 2, 3] } },
    });

    expect(id).toBe('evt-1');
    const [sql, params] = client.query.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain('INSERT INTO outbox_events');
    expect(params).toEqual([
      'session',
      'a-1',
      'session.created',
      'session.created',
      JSON.stringify({ nested: { data: [1, 2, 3] } }),
    ]);
    expect(query).not.toHaveBeenCalled();
  });

  it('claims a leased batch in one autocommit statement with SKIP LOCKED', async () => {
    query.mockResolvedValue({ rows: [{ id: 'e1' }] });

    const rows = await repository.claimBatch(10, 'lease-1', 120);

    expect(rows).toEqual([{ id: 'e1' }]);
    expect(query).toHaveBeenCalledTimes(1);
    const [sql, params] = query.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain('FOR UPDATE SKIP LOCKED');
    expect(sql).toContain('SET lease_token = $2');
    expect(sql).toContain("WHERE status = 'pending'");
    expect(params).toEqual([10, 'lease-1', 120]);
  });

  it('tolerates an empty driver result when claiming', async () => {
    query.mockResolvedValue(undefined);
    await expect(repository.claimBatch(1, 't', 1)).resolves.toEqual([]);
  });

  it('marks processed only under the lease token', async () => {
    query.mockResolvedValue({ rowCount: 2 });
    await repository.markProcessed(['e1', 'e2'], 'lease-1');
    const [sql, params] = query.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain("SET status = 'processed'");
    expect(sql).toContain('lease_token = $2');
    expect(params).toEqual([['e1', 'e2'], 'lease-1']);
  });

  it('schedules a retry guarded by the lease token and releases the lease', async () => {
    query.mockResolvedValue({ rowCount: 1 });
    await repository.scheduleRetry('e1', 'lease-1', 2, 'boom', 4000);
    const [sql, params] = query.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain('SET retry_count = $1, error_message = $2');
    expect(sql).toContain('lease_token = NULL');
    expect(sql).toContain('WHERE id = $4 AND lease_token = $5');
    expect(params).toEqual([2, 'boom', 4000, 'e1', 'lease-1']);
  });

  it('fails a leased row on the transaction client and reports rows updated', async () => {
    const client = {
      query: jest.fn().mockResolvedValue({ rowCount: 1, rows: [] }),
    };
    const updated = await repository.markFailed(
      client as never,
      'e1',
      'lease-1',
      5,
      'boom',
    );
    expect(updated).toBe(1);
    const [sql, params] = client.query.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain("SET status = 'failed'");
    expect(params).toEqual([5, 'boom', 'e1', 'lease-1']);
  });

  it('re-arms only failed rows when an operator replays an outbox dead letter', async () => {
    const client = { query: jest.fn().mockResolvedValue({ rowCount: 0 }) };
    await expect(
      repository.resetFailedToPending(client as never, 'e1'),
    ).resolves.toBe(0);
    const [sql, params] = client.query.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain("SET status = 'pending'");
    expect(sql).toContain("status = 'failed'");
    expect(params).toEqual(['e1']);
  });
});
