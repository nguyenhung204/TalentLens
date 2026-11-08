import { RateLimitService } from './rate-limit.service';
import type { RateLimitConfig } from './interfaces';

/** Job 005 I10 / AC6.2: an admin can never rate-limit themselves out. */
describe('RateLimitService built-in exemptions (job 005)', () => {
  const catchAll: RateLimitConfig = {
    id: 'c',
    endpoint_pattern: '/*',
    max_requests: 1,
    window_seconds: 86_400,
    http_method: null,
    exempt: false,
  };

  async function service(rows: RateLimitConfig[]) {
    const configs = {
      findAll: jest.fn().mockResolvedValue(rows),
      findAllLegacy: jest.fn(),
    };
    const s = new RateLimitService({} as never, configs as never);
    await s.loadConfigs();
    return s;
  }

  it.each([
    ['/auth/login', 'POST'],
    ['/admin/rate-limits', 'GET'],
    ['/admin/rate-limits/x', 'PATCH'],
    ['/admin/rate-limits/:id', 'PATCH'],
  ])('%s %s is never throttled even under a catch-all', async (path, verb) => {
    const s = await service([catchAll]);
    expect(s.findConfigForEndpoint(path, verb)).toBeUndefined();
  });

  it('still throttles everything else under the catch-all', async () => {
    const s = await service([catchAll]);
    expect(s.findConfigForEndpoint('/auth/register', 'POST')).toBe(catchAll);
    expect(s.findConfigForEndpoint('/admin/rate-limitsx', 'GET')).toBe(
      catchAll,
    );
    expect(s.findConfigForEndpoint('/admin/users', 'GET')).toBe(catchAll);
  });
});
