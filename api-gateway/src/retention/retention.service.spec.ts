import { ConfigService } from '@nestjs/config';
import { RetentionRepository } from '../database';
import { RetentionService } from './retention.service';

interface MediaRow {
  id: string;
  minio_path: string;
  created_at: string;
}

/**
 * In-memory stand-in for the two statements the purge issues. The SELECT
 * honours the keyset cursor ($3/$4) and LIMIT ($2) the same way Postgres
 * would; every row in the table is treated as already expired.
 */
function fakeDatabase(rows: MediaRow[], { lockGranted = true } = {}) {
  const table = [...rows].sort((a, b) =>
    a.created_at === b.created_at
      ? a.id.localeCompare(b.id)
      : a.created_at.localeCompare(b.created_at),
  );
  const selects: unknown[][] = [];
  const query = jest.fn(async (sql: string, params: unknown[]) => {
    if (sql.includes('FROM interview_media AS media')) {
      selects.push(params);
      const [, limit, cursorAt, cursorId] = params as [
        number,
        number,
        string | null,
        string | null,
      ];
      const page = table
        .filter(
          (row) =>
            cursorAt === null ||
            row.created_at > cursorAt ||
            (row.created_at === cursorAt && row.id > String(cursorId)),
        )
        .slice(0, limit);
      return { rows: page.map((row) => ({ ...row })), rowCount: page.length };
    }
    if (sql.includes('maintenance_job_runs')) {
      return { rows: [], rowCount: 1 };
    }
    if (sql.startsWith('DELETE FROM interview_media')) {
      const index = table.findIndex((row) => row.id === params[0]);
      if (index >= 0) table.splice(index, 1);
      return { rows: [], rowCount: index >= 0 ? 1 : 0 };
    }
    throw new Error(`unexpected SQL: ${sql}`);
  });
  const lockClient = {
    query: jest.fn(async (sql: string) =>
      sql.includes('pg_try_advisory_lock')
        ? { rows: [{ locked: lockGranted }] }
        : { rows: [] },
    ),
    release: jest.fn(),
  };
  const db = { query, getClient: jest.fn().mockResolvedValue(lockClient) };
  return { db, table, selects, lockClient };
}

function mediaRows(count: number, prefix = 'm'): MediaRow[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `${prefix}-${String(i).padStart(4, '0')}`,
    minio_path: `s3://interview-platform/sessions/s/${prefix}-${i}.webm`,
    // Same millisecond, distinct microseconds: a Date-based cursor would loop.
    created_at: `2026-01-01 00:00:00.${String(100000 + i).padStart(6, '0')}+00`,
  }));
}

function makeService(
  db: unknown,
  minio: { removeObject: jest.Mock },
  batchSize: number,
) {
  return new RetentionService(
    new RetentionRepository(db as never),
    minio as never,
    new ConfigService({
      MEDIA_RETENTION_DAYS: '90',
      RETENTION_BATCH_SIZE: String(batchSize),
    }),
  );
}

describe('RetentionService.purgeExpiredMedia', () => {
  it('keeps going batch after batch until the backlog is drained', async () => {
    const { db, table, selects } = fakeDatabase(mediaRows(7));
    const minio = { removeObject: jest.fn().mockResolvedValue(undefined) };

    await expect(makeService(db, minio, 2).purgeExpiredMedia()).resolves.toBe(
      7,
    );

    expect(table).toHaveLength(0);
    expect(selects).toHaveLength(4); // 2 + 2 + 2 + 1
  });

  it('does not let failing rows at the head block the rows behind them', async () => {
    const rows = mediaRows(6);
    const { db, table } = fakeDatabase(rows);
    const poisoned = new Set(
      [rows[0].minio_path, rows[1].minio_path].map((p) =>
        p.replace('s3://interview-platform/', ''),
      ),
    );
    const minio = {
      removeObject: jest.fn(async (_bucket: string, name: string) => {
        if (poisoned.has(name)) throw new Error('AccessDenied');
      }),
    };

    await expect(makeService(db, minio, 2).purgeExpiredMedia()).resolves.toBe(
      4,
    );

    // The two failures stay for the next run; everything else is gone.
    expect(table.map((row) => row.id)).toEqual([rows[0].id, rows[1].id]);
  });

  it('moves past rows with an unsupported object path', async () => {
    const rows = mediaRows(4);
    rows[0].minio_path = 'http://elsewhere/object.webm';
    rows[1].minio_path = '';
    const { db, table } = fakeDatabase(rows);
    const minio = { removeObject: jest.fn().mockResolvedValue(undefined) };

    await expect(makeService(db, minio, 2).purgeExpiredMedia()).resolves.toBe(
      2,
    );

    expect(table).toHaveLength(2);
    expect(minio.removeObject).toHaveBeenCalledTimes(2);
  });

  it('pages with the full-precision created_at text as the cursor', async () => {
    const rows = mediaRows(3);
    const { db, selects } = fakeDatabase(rows);
    const minio = {
      removeObject: jest.fn().mockRejectedValue(new Error('down')),
    };

    await makeService(db, minio, 2).purgeExpiredMedia();

    expect(selects[0].slice(2)).toEqual([null, null]);
    expect(selects[1].slice(2)).toEqual([rows[1].created_at, rows[1].id]);
  });

  it('stops after the per-run batch cap and leaves the rest for the next run', async () => {
    const { db, table, selects } = fakeDatabase(mediaRows(150));
    const minio = { removeObject: jest.fn().mockResolvedValue(undefined) };

    await expect(makeService(db, minio, 1).purgeExpiredMedia()).resolves.toBe(
      100,
    );

    expect(selects).toHaveLength(100);
    expect(table).toHaveLength(50);
  });

  it('skips the run entirely when another replica holds the advisory lock', async () => {
    const { db, selects, lockClient } = fakeDatabase(mediaRows(3), {
      lockGranted: false,
    });
    const minio = { removeObject: jest.fn() };

    await expect(makeService(db, minio, 2).purgeExpiredMedia()).resolves.toBe(
      0,
    );

    expect(selects).toHaveLength(0);
    expect(minio.removeObject).not.toHaveBeenCalled();
    expect(lockClient.query).not.toHaveBeenCalledWith(
      expect.stringContaining('pg_advisory_unlock'),
      expect.anything(),
    );
    expect(lockClient.release).toHaveBeenCalled();
  });

  it('releases the lock and the connection even when the purge throws', async () => {
    const { db, lockClient } = fakeDatabase(mediaRows(1));
    const select = db.query.getMockImplementation()!;
    db.query.mockImplementation(async (sql: string, params: unknown[]) => {
      if (sql.includes('FROM interview_media AS media')) {
        throw new Error('statement timeout');
      }
      return select(sql, params);
    });
    const minio = { removeObject: jest.fn() };

    await expect(makeService(db, minio, 2).purgeExpiredMedia()).rejects.toThrow(
      'statement timeout',
    );

    expect(lockClient.query).toHaveBeenCalledWith(
      'SELECT pg_advisory_unlock(hashtext($1))',
      ['retention:interview_media_purge'],
    );
    expect(lockClient.release).toHaveBeenCalledTimes(1);
  });
});
