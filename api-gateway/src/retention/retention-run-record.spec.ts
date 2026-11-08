import { ConfigService } from '@nestjs/config';
import { RetentionService } from './retention.service';
import { readRetentionPolicy } from './retention-policy';

/** Job 005 P6 (AC6.4): the purge records its latest run, best effort. */
function fakeRepo(rows: { id: string; minio_path: string }[]) {
  return {
    withAdvisoryLock: jest.fn(async (_name: string, work: () => unknown) => ({
      acquired: true,
      result: await work(),
    })),
    findExpiredMediaBatch: jest
      .fn()
      .mockResolvedValue(
        rows.map((r, i) => ({ ...r, created_at: `2026-01-01 00:00:0${i}+00` })),
      ),
    deleteMediaRecord: jest.fn().mockResolvedValue(true),
    recordRunStart: jest.fn().mockResolvedValue(undefined),
    recordRunFinish: jest.fn().mockResolvedValue(undefined),
  };
}

function service(repo: ReturnType<typeof fakeRepo>, minio: unknown) {
  return new RetentionService(
    repo as never,
    minio as never,
    new ConfigService({ RETENTION_BATCH_SIZE: '10' }),
  );
}

const ROWS = [
  { id: 'a', minio_path: 's3://interview-platform/x/a.webm' },
  { id: 'b', minio_path: 'bad-path' },
];

describe('RetentionService run record (job 005 P6)', () => {
  it('records running then succeeded with the purge summary', async () => {
    const repo = fakeRepo(ROWS);
    const minio = { removeObject: jest.fn().mockResolvedValue(undefined) };

    await expect(service(repo, minio).purgeExpiredMedia()).resolves.toBe(1);

    expect(repo.recordRunStart).toHaveBeenCalledWith(
      'media_purge',
      expect.any(String),
    );
    expect(repo.recordRunFinish).toHaveBeenCalledWith('media_purge', {
      status: 'succeeded',
      summary: { scanned: 2, removed: 1, failed: 0, skipped: 1 },
    });
  });

  it('records failed with the error when the purge throws', async () => {
    const repo = fakeRepo(ROWS);
    repo.findExpiredMediaBatch.mockRejectedValue(new Error('x'.repeat(900)));

    await expect(service(repo, {}).purgeExpiredMedia()).rejects.toThrow();

    const [, finish] = repo.recordRunFinish.mock.calls[0];
    expect(finish.status).toBe('failed');
    expect(finish.error).toHaveLength(500);
  });

  it('still purges when writing the run record fails', async () => {
    const repo = fakeRepo(ROWS);
    repo.recordRunStart.mockRejectedValue(new Error('no table'));
    repo.recordRunFinish.mockRejectedValue(new Error('no table'));
    const minio = { removeObject: jest.fn().mockResolvedValue(undefined) };

    await expect(service(repo, minio).purgeExpiredMedia()).resolves.toBe(1);
    expect(repo.deleteMediaRecord).toHaveBeenCalledTimes(1);
  });

  it('writes nothing when another replica holds the lock', async () => {
    const repo = fakeRepo(ROWS);
    repo.withAdvisoryLock.mockResolvedValue({ acquired: false } as never);

    await expect(service(repo, {}).purgeExpiredMedia()).resolves.toBe(0);
    expect(repo.recordRunStart).not.toHaveBeenCalled();
    expect(repo.recordRunFinish).not.toHaveBeenCalled();
  });
});

describe('readRetentionPolicy', () => {
  const env = (values: Record<string, string>) => (key: string) => values[key];

  it('reads the policy from env', () => {
    expect(
      readRetentionPolicy(
        env({ MEDIA_RETENTION_DAYS: '30', RETENTION_BATCH_SIZE: '9999' }),
      ),
    ).toEqual({
      enabled: true,
      defaultDays: 30,
      batchSize: 500,
      maxBatchesPerRun: 100,
      intervalHours: 24,
    });
  });

  it('falls back to defaults and honours the kill switch', () => {
    expect(
      readRetentionPolicy(env({ RETENTION_JOB_ENABLED: 'false' })),
    ).toMatchObject({ enabled: false, defaultDays: 90, batchSize: 100 });
  });
});
