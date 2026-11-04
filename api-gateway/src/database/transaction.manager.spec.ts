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

  it('releases WITH the rollback error (connection destroyed) when ROLLBACK rejects', async () => {
    const rollbackFailure = new Error('connection closed');
    const { manager, client } = setup(async (sql) => {
      if (sql === 'ROLLBACK') throw rollbackFailure;
    });
    await expect(
      manager.execute(async () => {
        throw new Error('original');
      }),
    ).rejects.toThrow('original');
    expect(client.release).toHaveBeenCalledTimes(1);
    expect(client.release).toHaveBeenCalledWith(rollbackFailure);
  });

  it('wraps a non-Error ROLLBACK rejection into an Error for release(err)', async () => {
    const { manager, client } = setup(async (sql) => {
      if (sql === 'ROLLBACK') throw 'socket gone';
    });
    await expect(
      manager.execute(async () => Promise.reject(new Error('original'))),
    ).rejects.toThrow('original');
    expect(client.release).toHaveBeenCalledTimes(1);
    expect(client.release).toHaveBeenCalledWith(expect.any(Error));
    expect((client.release.mock.calls[0][0] as Error).message).toBe(
      'socket gone',
    );
  });

  it.each([undefined, null, '', 0])(
    'still destroys the connection when ROLLBACK rejects with falsy %p',
    async (falsy) => {
      const { manager, client } = setup(async (sql) => {
        if (sql === 'ROLLBACK') throw falsy;
      });
      await expect(
        manager.execute(async () => Promise.reject(new Error('original'))),
      ).rejects.toThrow('original');
      expect(client.release).toHaveBeenCalledTimes(1);
      expect(client.release).toHaveBeenCalledWith(expect.any(Error));
    },
  );

  it('releases with no error (client returned to pool) on the success and clean-rollback paths', async () => {
    const ok = setup();
    await ok.manager.execute(async () => 1);
    expect(ok.client.release).toHaveBeenCalledWith(undefined);

    const failing = setup();
    await expect(
      failing.manager.execute(async () => {
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expect(failing.client.release).toHaveBeenCalledWith(undefined);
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
