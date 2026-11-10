import { ServiceUnavailableException } from '@nestjs/common';
import { GetTrendUseCase } from './get-trend.use-case';

function setup() {
  const client = {};
  const tx = {
    execute: jest.fn((work: (c: unknown) => Promise<unknown>) => work(client)),
  };
  const trends = {
    applyStatementTimeout: jest.fn().mockResolvedValue(undefined),
    sessions: jest.fn(),
    quality: jest.fn(),
    mail: jest.fn(),
  };
  const eventTrends = {
    deadLetters: jest.fn(),
    outbox: jest.fn(),
    adminActions: jest.fn(),
  };
  const useCase = new GetTrendUseCase(
    tx as never,
    trends as never,
    eventTrends as never,
  );
  return { useCase, tx, trends, eventTrends, client };
}

describe('GetTrendUseCase', () => {
  it('queries the metric with the VN window under a statement timeout', async () => {
    const { useCase, trends, client } = setup();
    trends.sessions.mockResolvedValue([
      {
        t: '2026-11-08T00:00:00+07:00',
        created: 2,
        completed: '1',
        failed: 0,
        completedOfCreated: 1,
      },
    ]);
    const result = await useCase.execute('sessions', '30d');
    expect(trends.applyStatementTimeout).toHaveBeenCalledWith(client);
    expect(trends.sessions).toHaveBeenCalledWith(client, {
      timezone: 'Asia/Ho_Chi_Minh',
      unit: 'day',
      buckets: 30,
      offsetLabel: '+07:00',
    });
    expect(result).toEqual({
      metric: 'sessions',
      range: '30d',
      unit: 'day',
      timezone: 'Asia/Ho_Chi_Minh',
      series: ['created', 'completed', 'failed', 'completedOfCreated'],
      buckets: [
        {
          t: '2026-11-08T00:00:00+07:00',
          created: 2,
          completed: 1,
          failed: 0,
          completedOfCreated: 1,
        },
      ],
    });
  });

  it('keeps null averages as null (quality buckets without sessions)', async () => {
    const { useCase, trends } = setup();
    trends.quality.mockResolvedValue([
      { t: 'x', completed: 0, avgDurationSec: null, avgScore: null },
    ]);
    const result = await useCase.execute('quality', '24h');
    expect(result.unit).toBe('hour');
    expect(result.buckets[0]).toEqual({
      t: 'x',
      completed: 0,
      avgDurationSec: null,
      avgScore: null,
    });
  });

  it('routes event metrics to the events repository', async () => {
    const { useCase, eventTrends } = setup();
    eventTrends.deadLetters.mockResolvedValue([]);
    eventTrends.outbox.mockResolvedValue([]);
    eventTrends.adminActions.mockResolvedValue([]);
    await useCase.execute('dead-letters', '7d');
    await useCase.execute('outbox', '7d');
    await useCase.execute('admin-actions', '7d');
    expect(eventTrends.deadLetters).toHaveBeenCalledTimes(1);
    expect(eventTrends.outbox).toHaveBeenCalledTimes(1);
    expect(eventTrends.adminActions).toHaveBeenCalledTimes(1);
  });

  it('two calls with the same key within 60 s run one query (AC2.4)', async () => {
    const { useCase, trends } = setup();
    trends.sessions.mockResolvedValue([]);
    await Promise.all([
      useCase.execute('sessions', '7d'),
      useCase.execute('sessions', '7d'),
    ]);
    await useCase.execute('sessions', '7d');
    expect(trends.sessions).toHaveBeenCalledTimes(1);
    await useCase.execute('sessions', '30d');
    expect(trends.sessions).toHaveBeenCalledTimes(2);
  });

  it('expires the cache after 60 s', async () => {
    const { useCase, trends } = setup();
    trends.mail.mockResolvedValue([]);
    const now = jest.spyOn(Date, 'now').mockReturnValue(1_000_000);
    await useCase.execute('mail', '7d');
    now.mockReturnValue(1_000_000 + 60_001);
    await useCase.execute('mail', '7d');
    expect(trends.mail).toHaveBeenCalledTimes(2);
    now.mockRestore();
  });

  it('maps 57014 to 503 TREND_TIMEOUT and does not cache the failure (AC2.4)', async () => {
    const { useCase, trends } = setup();
    trends.sessions.mockRejectedValueOnce(
      Object.assign(new Error('canceling statement'), { code: '57014' }),
    );
    const error = await useCase.execute('sessions', '7d').catch((e) => e);
    expect(error).toBeInstanceOf(ServiceUnavailableException);
    expect(error.getResponse()).toEqual({
      statusCode: 503,
      message: 'Trend query timed out',
      code: 'TREND_TIMEOUT',
    });
    trends.sessions.mockResolvedValueOnce([]);
    await expect(useCase.execute('sessions', '7d')).resolves.toMatchObject({
      buckets: [],
    });
    expect(trends.sessions).toHaveBeenCalledTimes(2);
  });

  it('maps other DB errors to 503 TREND_UNAVAILABLE', async () => {
    const { useCase, tx } = setup();
    tx.execute.mockRejectedValueOnce(new Error('connection refused'));
    const error = await useCase.execute('outbox', '7d').catch((e) => e);
    expect(error.getResponse()).toMatchObject({ code: 'TREND_UNAVAILABLE' });
  });
});
