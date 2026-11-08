import { ConflictException } from '@nestjs/common';
import { AdminOpsController } from './admin-ops.controller';
import { GetTrendUseCase } from './application/get-trend.use-case';
import { RetryOutboxEventUseCase } from './application/retry-outbox-event.use-case';
import { resolveAdminPage, toPaginated } from './domain/page';

/**
 * Tester cases for job 005 (round 1): branches and hostile inputs the
 * builder's specs do not pin down.
 */

describe('GET /admin/ops/audit-logs mode switch (AC2.7)', () => {
  function controller() {
    const audit = {
      list: jest.fn().mockResolvedValue({ items: [], nextCursor: null }),
    };
    const auditPage = {
      execute: jest.fn().mockResolvedValue({ items: [], total: 0 }),
    };
    const ctrl = new AdminOpsController(
      {} as never,
      {} as never,
      audit as never,
      {} as never,
      auditPage as never,
    );
    return { ctrl, audit, auditPage };
  }

  it('without page keeps the keyset cursor response', async () => {
    const { ctrl, audit, auditPage } = controller();
    await ctrl.auditLogs({ cursor: 'abc', limit: 50 });
    expect(audit.list).toHaveBeenCalledWith({ cursor: 'abc', limit: 50 });
    expect(auditPage.execute).not.toHaveBeenCalled();
  });

  it('with page switches to numbered pages', async () => {
    const { ctrl, audit, auditPage } = controller();
    await ctrl.auditLogs({ page: 2, pageSize: 50 });
    expect(auditPage.execute).toHaveBeenCalledWith({ page: 2, pageSize: 50 });
    expect(audit.list).not.toHaveBeenCalled();
  });
});

describe('resolveAdminPage with hostile input (I11)', () => {
  it.each([
    [{ page: 'abc', pageSize: 'xyz' }, 1, 20],
    [{ page: -5, pageSize: -1 }, 1, 1],
    [{ page: 0, pageSize: 0 }, 1, 1],
    [{ page: 2.9, pageSize: 10.7 }, 2, 10],
    [{ page: '1e400', pageSize: '1e400' }, 1, 20],
    [{ page: 3, pageSize: 5000 }, 3, 100],
  ])('%j -> page %i, pageSize %i', (input, page, pageSize) => {
    const out = resolveAdminPage(input);
    expect(out).toEqual({ page, pageSize, offset: (page - 1) * pageSize });
  });

  it('a page past the end keeps total and totalPages (AC2.6)', () => {
    expect(toPaginated([], 230, 13, 20)).toEqual({
      items: [],
      total: 230,
      page: 13,
      pageSize: 20,
      totalPages: 12,
    });
    expect(toPaginated([], 0, 1, 20).totalPages).toBe(0);
  });
});

describe('GetTrendUseCase concurrency (AC2.4)', () => {
  function setup() {
    const tx = {
      execute: jest.fn((work: (c: unknown) => Promise<unknown>) => work({})),
    };
    const trends = {
      applyStatementTimeout: jest.fn().mockResolvedValue(undefined),
      sessions: jest.fn(),
      quality: jest.fn(),
      mail: jest.fn(),
    };
    const useCase = new GetTrendUseCase(
      tx as never,
      trends as never,
      {} as never,
    );
    return { useCase, trends };
  }

  it('callers sharing an in-flight failure all get 503; the next call queries again', async () => {
    const { useCase, trends } = setup();
    let fail!: (e: unknown) => void;
    const pending = new Promise((_, reject) => (fail = reject));
    trends.sessions.mockImplementationOnce(() => pending);
    const a = useCase.execute('sessions', '24h');
    const b = useCase.execute('sessions', '24h');
    fail(Object.assign(new Error('canceling statement'), { code: '57014' }));
    for (const p of [a, b]) {
      await expect(p).rejects.toMatchObject({
        response: { code: 'TREND_TIMEOUT', statusCode: 503 },
      });
    }
    expect(trends.sessions).toHaveBeenCalledTimes(1);
    trends.sessions.mockResolvedValueOnce([{ t: 'x', created: 1 }]);
    await expect(useCase.execute('sessions', '24h')).resolves.toMatchObject({
      buckets: [{ t: 'x', created: 1 }],
    });
    expect(trends.sessions).toHaveBeenCalledTimes(2);
  });

  it('a non-numeric aggregate becomes null, never NaN', async () => {
    const { useCase, trends } = setup();
    trends.quality.mockResolvedValue([
      { t: 'x', completed: '3', avgDurationSec: 'NaN', avgScore: null },
    ]);
    const out = await useCase.execute('quality', '7d');
    expect(out.buckets[0]).toEqual({
      t: 'x',
      completed: 3,
      avgDurationSec: null,
      avgScore: null,
    });
  });
});

describe('RetryOutboxEventUseCase failure paths (AC7.2)', () => {
  const ID = '00000000-0000-4000-8000-0000000000aa';
  function setup(replayError: unknown) {
    const outboxEvents = {
      findAdminById: jest.fn().mockResolvedValue({
        id: ID,
        status: 'failed',
        topic: 't',
        event_type: 'e',
      }),
      resetFailedToPending: jest.fn().mockResolvedValue(1),
    };
    const deadLetters = {
      findOpenBySourceEvent: jest.fn().mockResolvedValue({ id: 'dlq-1' }),
    };
    const replay = { execute: jest.fn().mockRejectedValue(replayError) };
    const audit = { record: jest.fn() };
    const tx = { execute: jest.fn() };
    const retry = new RetryOutboxEventUseCase(
      outboxEvents as never,
      deadLetters as never,
      replay as never,
      tx as never,
      audit as never,
    );
    return { retry, outboxEvents, audit, tx };
  }

  it('a DLQ replay that loses a race surfaces its error and never falls back to a direct reset', async () => {
    const busy = new ConflictException('Dead letter is being processed');
    const { retry, outboxEvents, audit, tx } = setup(busy);
    await expect(retry.execute(ID, 'admin-1')).rejects.toBe(busy);
    expect(outboxEvents.resetFailedToPending).not.toHaveBeenCalled();
    expect(tx.execute).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });
});
