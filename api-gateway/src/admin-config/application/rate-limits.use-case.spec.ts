import { NotFoundException } from '@nestjs/common';
import { ListRateLimitsUseCase } from './list-rate-limits.use-case';
import { UpdateRateLimitUseCase } from './update-rate-limit.use-case';

const ID = '00000000-0000-4000-8000-0000000000aa';
const CATCH_ALL = {
  id: ID,
  endpoint_pattern: '/*',
  http_method: null,
  max_requests: 600,
  window_seconds: 60,
  exempt: false,
};

function setup(row: Record<string, unknown> | null = CATCH_ALL) {
  const client = { tx: true };
  const configs = {
    findAll: jest.fn(),
    findById: jest.fn().mockResolvedValue(row),
    update: jest.fn(async (_c: unknown, _id: string, patch: object) => ({
      ...row,
      ...patch,
    })),
  };
  const audit = { record: jest.fn().mockResolvedValue(undefined) };
  const rateLimits = { loadConfigs: jest.fn().mockResolvedValue(undefined) };
  const tx = {
    execute: jest.fn((work: (c: unknown) => unknown) => work(client)),
  };
  const update = new UpdateRateLimitUseCase(
    tx as never,
    configs as never,
    audit as never,
    rateLimits as never,
  );
  return { client, configs, audit, rateLimits, update };
}

describe('UpdateRateLimitUseCase (E18, AC6.1/AC6.3)', () => {
  it.each([
    { maxRequests: 30, windowSeconds: 60 },
    { exempt: true },
    { maxRequests: 0 },
    { windowSeconds: 86_401 },
    {},
  ])(
    'rejects %o on the catch-all with INVALID_LIMIT, no audit',
    async (patch) => {
      const f = setup();
      await expect(f.update.execute('actor', ID, patch)).rejects.toMatchObject({
        response: { statusCode: 400, code: 'INVALID_LIMIT' },
      });
      expect(f.configs.update).not.toHaveBeenCalled();
      expect(f.audit.record).not.toHaveBeenCalled();
      expect(f.rateLimits.loadConfigs).not.toHaveBeenCalled();
    },
  );

  it('updates, audits before/after in the same tx, then reloads once', async () => {
    const f = setup();
    const item = await f.update.execute('actor', ID, {
      maxRequests: 1200,
      windowSeconds: 60,
    });
    expect(f.configs.findById).toHaveBeenCalledWith(ID, f.client);
    expect(f.configs.update).toHaveBeenCalledWith(f.client, ID, {
      max_requests: 1200,
      window_seconds: 60,
      exempt: false,
    });
    expect(f.audit.record).toHaveBeenCalledTimes(1);
    expect(f.audit.record).toHaveBeenCalledWith(
      {
        actorUserId: 'actor',
        action: 'rate_limit.update',
        entityType: 'rate_limit_config',
        entityId: ID,
        payload: {
          before: { maxRequests: 600, windowSeconds: 60, exempt: false },
          after: { maxRequests: 1200, windowSeconds: 60, exempt: false },
          endpointPattern: '/*',
          httpMethod: null,
        },
      },
      f.client,
    );
    expect(f.rateLimits.loadConfigs).toHaveBeenCalledTimes(1);
    expect(item).toMatchObject({ maxRequests: 1200, isCatchAll: true });
  });

  it('is a no-op without audit when nothing changes', async () => {
    const f = setup();
    await f.update.execute('actor', ID, { maxRequests: 600 });
    expect(f.configs.update).not.toHaveBeenCalled();
    expect(f.audit.record).not.toHaveBeenCalled();
    expect(f.rateLimits.loadConfigs).not.toHaveBeenCalled();
  });

  it('returns 404 for an unknown row', async () => {
    const f = setup(null);
    await expect(
      f.update.execute('actor', ID, { maxRequests: 5 }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('ListRateLimitsUseCase (E17)', () => {
  it('puts the catch-all first and exposes reload interval and built-in exemptions', async () => {
    const configs = {
      findAll: jest.fn().mockResolvedValue([
        {
          ...CATCH_ALL,
          id: 'b',
          endpoint_pattern: '/cv/*',
          http_method: 'POST',
        },
        CATCH_ALL,
      ]),
    };
    const result = await new ListRateLimitsUseCase(configs as never).execute();
    expect(result.items.map((i) => i.endpointPattern)).toEqual(['/*', '/cv/*']);
    expect(result.items[1]).toMatchObject({
      httpMethod: 'POST',
      isCatchAll: false,
    });
    expect(result.reloadIntervalSeconds).toBe(60);
    expect(result.builtInExempt).toEqual(
      expect.arrayContaining(['/auth/login', '/admin/rate-limits*']),
    );
  });
});
