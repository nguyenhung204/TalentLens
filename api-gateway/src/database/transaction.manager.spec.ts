import { DatabaseService } from './database.service';
import { TransactionManager } from './transaction.manager';

describe('TransactionManager.execute', () => {
  function setup(queryImpl?: (sql: string) => Promise<unknown>) {
    const sqls: string[] = [];
    const client = {
      query: jest.fn(async (sql: string) => {
        sqls.push(sql);
        return queryImpl ? queryImpl(sql) : undefined;
      }),
      release: jest.fn(),
    };
    const db = { getClient: jest.fn().mockResolvedValue(client) };
    const manager = new TransactionManager(db as unknown as DatabaseService);
    return { manager, client, sqls };
  }

  it('wraps work in BEGIN/COMMIT, returns its result and releases the client', async () => {
    const { manager, client, sqls } = setup();
    const result = await manager.execute(async (c) => {
      expect(c).toBe(client);
      return 42;
    });
    expect(result).toBe(42);
    expect(sqls).toEqual(['BEGIN', 'COMMIT']);
    expect(client.release).toHaveBeenCalledTimes(1);
  });

  it('rolls back, rethrows and releases when work throws', async () => {
    const { manager, client, sqls } = setup();
    const boom = new Error('boom');
    await expect(
      manager.execute(async () => {
        throw boom;
      }),
    ).rejects.toBe(boom);
    expect(sqls).toEqual(['BEGIN', 'ROLLBACK']);
    expect(sqls).not.toContain('COMMIT');
    expect(client.release).toHaveBeenCalledTimes(1);
  });

  it('does not mask the original error when ROLLBACK itself fails', async () => {
    const { manager, client } = setup(async (sql) => {
      if (sql === 'ROLLBACK') throw new Error('connection closed');
    });
    const original = new Error('original');
    await expect(
      manager.execute(async () => {
        throw original;
      }),
    ).rejects.toBe(original);
    expect(client.release).toHaveBeenCalledTimes(1);
  });

  it('rolls back and releases when COMMIT fails', async () => {
    const { manager, client, sqls } = setup(async (sql) => {
      if (sql === 'COMMIT') throw new Error('commit failed');
    });
    await expect(manager.execute(async () => 1)).rejects.toThrow(
      'commit failed',
    );
    expect(sqls).toEqual(['BEGIN', 'COMMIT', 'ROLLBACK']);
    expect(client.release).toHaveBeenCalledTimes(1);
  });

  it('releases the client when BEGIN fails and never runs the work', async () => {
    const { manager, client } = setup(async (sql) => {
      if (sql === 'BEGIN') throw new Error('no tx');
    });
    const work = jest.fn();
    await expect(manager.execute(work)).rejects.toThrow('no tx');
    expect(work).not.toHaveBeenCalled();
    expect(client.release).toHaveBeenCalledTimes(1);
  });
});
