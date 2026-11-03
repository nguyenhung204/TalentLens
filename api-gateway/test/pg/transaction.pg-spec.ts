import type { PoolClient } from 'pg';
import { count, createPgContext, PgContext, resetDatabase } from './setup';

describe('TransactionManager on real PostgreSQL', () => {
  let ctx: PgContext;

  beforeAll(async () => {
    ctx = await createPgContext();
  });
  afterAll(async () => ctx.close());
  beforeEach(async () => resetDatabase(ctx.db));

  const insertUser = (client: PoolClient, email: string) =>
    client.query(
      `INSERT INTO users (email, password_hash, roles) VALUES ($1, 'x', '{candidate}')`,
      [email],
    );

  /** Spy on getClient so a test can observe release() of the real client. */
  function captureClient() {
    const captured: { client?: PoolClient; release?: jest.SpyInstance } = {};
    const original = ctx.db.getClient.bind(ctx.db);
    jest.spyOn(ctx.db, 'getClient').mockImplementation(async () => {
      const client = await original();
      captured.client = client;
      captured.release = jest.spyOn(client, 'release');
      return client;
    });
    return captured;
  }

  afterEach(() => jest.restoreAllMocks());

  it('commits work and makes it visible to other connections', async () => {
    const result = await ctx.tx.execute(async (c) => {
      await insertUser(c, 'commit@pgtest.dev');
      return 'done';
    });
    expect(result).toBe('done');
    expect(
      await count(ctx.db, 'users', 'email = $1', ['commit@pgtest.dev']),
    ).toBe(1);
  });

  it('work is invisible outside the transaction until COMMIT', async () => {
    let seenInside = -1;
    await ctx.tx.execute(async (c) => {
      await insertUser(c, 'pending@pgtest.dev');
      seenInside = await count(ctx.db, 'users', 'email = $1', [
        'pending@pgtest.dev',
      ]);
    });
    expect(seenInside).toBe(0);
    expect(
      await count(ctx.db, 'users', 'email = $1', ['pending@pgtest.dev']),
    ).toBe(1);
  });

  it('ROLLBACKs when work throws, rethrows the original error object and releases the client', async () => {
    const captured = captureClient();
    const boom = new Error('business rule violated');

    await expect(
      ctx.tx.execute(async (c) => {
        await insertUser(c, 'rolled@pgtest.dev');
        await insertUser(c, 'rolled2@pgtest.dev');
        throw boom;
      }),
    ).rejects.toBe(boom);

    expect(await count(ctx.db, 'users', 'email LIKE $1', ['rolled%'])).toBe(0);
    expect(captured.release).toHaveBeenCalledTimes(1);
  });

  it('keeps the original database error (code 23505) and rolls back earlier statements', async () => {
    await ctx.db.query(
      `INSERT INTO users (email, password_hash) VALUES ('dup@pgtest.dev', 'x')`,
    );
    let caught: { code?: string } | undefined;
    try {
      await ctx.tx.execute(async (c) => {
        await insertUser(c, 'before-dup@pgtest.dev');
        await insertUser(c, 'dup@pgtest.dev'); // unique violation
      });
    } catch (error) {
      caught = error as { code?: string };
    }
    expect(caught?.code).toBe('23505');
    expect(
      await count(ctx.db, 'users', 'email = $1', ['before-dup@pgtest.dev']),
    ).toBe(0);
  });

  it('destroys the connection when ROLLBACK fails: release(err) once, work error surfaces, client no longer queryable, pool still serves', async () => {
    const captured = captureClient();
    const boom = new Error('work failed');

    await expect(
      ctx.tx.execute(async (c) => {
        const realQuery = c.query.bind(c) as (
          ...a: unknown[]
        ) => Promise<unknown>;
        (c as unknown as { query: unknown }).query = (
          sql: unknown,
          ...rest: unknown[]
        ) =>
          sql === 'ROLLBACK'
            ? Promise.reject(new Error('rollback failed'))
            : realQuery(sql, ...rest);
        await insertUser(c, 'leaky@pgtest.dev');
        throw boom;
      }),
    ).rejects.toBe(boom);

    // The original work error is what surfaces; the client is released
    // exactly once WITH the rollback error, which makes pg destroy it instead
    // of handing a connection with an open transaction back to the pool.
    expect(captured.release).toHaveBeenCalledTimes(1);
    expect(captured.release).toHaveBeenCalledWith(expect.any(Error));
    expect((captured.release!.mock.calls[0][0] as Error).message).toBe(
      'rollback failed',
    );

    delete (captured.client as unknown as { query?: unknown }).query; // un-patch
    await expect(captured.client!.query('SELECT 1')).rejects.toThrow();

    // The server aborted the orphaned transaction with the connection: the
    // uncommitted insert never became visible.
    expect(
      await count(ctx.db, 'users', 'email = $1', ['leaky@pgtest.dev']),
    ).toBe(0);

    // The pool replaces the destroyed connection and keeps serving.
    await expect(
      ctx.tx.execute(
        async (c) => (await c.query('SELECT 1 AS one')).rows[0].one,
      ),
    ).resolves.toBe(1);
  });

  it('does not leak pooled connections: 40 failing transactions on a 10-connection pool still leave it usable', async () => {
    for (let i = 0; i < 40; i += 1) {
      await expect(
        ctx.tx.execute(async (c) => {
          await insertUser(c, `leak${i}@pgtest.dev`);
          throw new Error('fail');
        }),
      ).rejects.toThrow('fail');
    }
    await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        ctx.tx.execute((c) => insertUser(c, `ok${i}@pgtest.dev`)),
      ),
    );
    expect(await count(ctx.db, 'users', 'email LIKE $1', ['leak%'])).toBe(0);
    expect(await count(ctx.db, 'users', 'email LIKE $1', ['ok%'])).toBe(10);
  });

  it('a transaction that ran after a failed one starts clean (no aborted-transaction state)', async () => {
    await expect(
      ctx.tx.execute(async (c) => {
        await c.query('SELECT 1/0');
      }),
    ).rejects.toThrow();
    await expect(
      ctx.tx.execute(
        async (c) => (await c.query('SELECT 1 AS one')).rows[0].one,
      ),
    ).resolves.toBe(1);
  });
});
