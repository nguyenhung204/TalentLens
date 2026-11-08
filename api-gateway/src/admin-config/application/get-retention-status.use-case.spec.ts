import { ConfigService } from '@nestjs/config';
import { GetRetentionStatusUseCase } from './get-retention-status.use-case';

function setup(env: Record<string, string>, run: unknown, expired: number) {
  const repo = {
    findLastRun: jest.fn().mockResolvedValue(run),
    countExpiredCapped: jest.fn().mockResolvedValue(expired),
  };
  const useCase = new GetRetentionStatusUseCase(
    repo as never,
    new ConfigService(env),
  );
  return { repo, useCase };
}

describe('GetRetentionStatusUseCase (E19, AC6.4)', () => {
  it('reads the policy from env and reports a never-run job', async () => {
    const { repo, useCase } = setup({ MEDIA_RETENTION_DAYS: '30' }, null, 12);
    const status = await useCase.execute();
    expect(status).toEqual({
      policy: {
        enabled: true,
        defaultDays: 30,
        batchSize: 100,
        maxBatchesPerRun: 100,
        intervalHours: 24,
      },
      lastRun: null,
      nextRunEstimate: null,
      expiredBacklog: 12,
      expiredBacklogCapped: false,
    });
    expect(repo.findLastRun).toHaveBeenCalledWith('media_purge');
    expect(repo.countExpiredCapped).toHaveBeenCalledWith(30, 10_000);
  });

  it('maps the last run, estimates the next one and caps the backlog', async () => {
    const run = {
      job_name: 'media_purge',
      status: 'succeeded',
      host: 'gw-1',
      started_at: new Date('2026-11-08T01:00:00Z'),
      finished_at: new Date('2026-11-08T01:05:00Z'),
      summary: { removed: 3 },
      error: null,
    };
    const { useCase } = setup({}, run, 10_001);
    const status = await useCase.execute();
    expect(status.lastRun).toEqual({
      status: 'succeeded',
      host: 'gw-1',
      startedAt: '2026-11-08T01:00:00.000Z',
      finishedAt: '2026-11-08T01:05:00.000Z',
      summary: { removed: 3 },
      error: null,
    });
    expect(status.nextRunEstimate).toBe('2026-11-09T01:05:00.000Z');
    expect(status.expiredBacklog).toBe(10_000);
    expect(status.expiredBacklogCapped).toBe(true);
  });

  it('has no next-run estimate while running or when the job is off', async () => {
    const running = {
      status: 'running',
      host: null,
      started_at: new Date(),
      finished_at: null,
      summary: {},
      error: null,
    };
    const inProgress = await setup({}, running, 0).useCase.execute();
    expect(inProgress.nextRunEstimate).toBeNull();
    const done = { ...running, status: 'succeeded', finished_at: new Date() };
    const off = await setup(
      { RETENTION_JOB_ENABLED: 'false' },
      done,
      0,
    ).useCase.execute();
    expect(off.nextRunEstimate).toBeNull();
  });
});
