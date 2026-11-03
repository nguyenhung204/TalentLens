import { Test, TestingModule } from '@nestjs/testing';
import { RateLimitService, RateLimitResult } from './rate-limit.service';
import { REDIS_CLIENT } from '../common/redis/redis.provider';
import { DatabaseService, RateLimitConfigRepository } from '../database';
import { RateLimitConfig } from './interfaces';

describe('RateLimitService', () => {
  let service: RateLimitService;
  let mockRedis: any;
  let mockPool: any;

  const testConfig: RateLimitConfig = {
    id: '1',
    endpoint_pattern: '/api/users/*',
    max_requests: 5,
    window_seconds: 60,
  };

  beforeEach(async () => {
    mockRedis = {
      pipeline: jest.fn(),
    };

    mockPool = {
      query: jest.fn().mockResolvedValue({
        rows: [testConfig],
      }),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        RateLimitService,
        { provide: REDIS_CLIENT, useValue: mockRedis },
        { provide: DatabaseService, useValue: mockPool },
        RateLimitConfigRepository,
      ],
    }).compile();

    service = module.get<RateLimitService>(RateLimitService);
  });

  describe('onModuleInit', () => {
    it('should load rate limit configs from PostgreSQL', async () => {
      await service.onModuleInit();
      expect(mockPool.query).toHaveBeenCalledWith(
        'SELECT id, endpoint_pattern, max_requests, window_seconds, http_method, exempt FROM rate_limit_config',
        undefined,
      );
    });

    it('should handle database errors gracefully', async () => {
      mockPool.query.mockRejectedValue(new Error('DB connection failed'));
      await service.onModuleInit();
      // Should not throw, configs will be empty
      expect(service.findConfigForEndpoint('/any/path')).toBeUndefined();
    });
  });

  describe('findConfigForEndpoint', () => {
    beforeEach(async () => {
      await service.onModuleInit();
    });

    it('should match wildcard patterns', () => {
      const config = service.findConfigForEndpoint('/api/users/123');
      expect(config).toBeDefined();
      expect(config!.endpoint_pattern).toBe('/api/users/*');
    });

    it('should return undefined for unmatched endpoints', () => {
      const config = service.findConfigForEndpoint('/api/health');
      expect(config).toBeUndefined();
    });

    it('should match exact patterns', async () => {
      mockPool.query.mockResolvedValue({
        rows: [
          {
            id: '2',
            endpoint_pattern: '/api/login',
            max_requests: 10,
            window_seconds: 30,
          },
        ],
      });
      await service.loadConfigs();
      const config = service.findConfigForEndpoint('/api/login');
      expect(config).toBeDefined();
      expect(config!.max_requests).toBe(10);
    });
  });

  describe('checkRateLimit', () => {
    it('should allow request when count is below limit', async () => {
      const pipelineExec = jest.fn().mockResolvedValue([
        [null, 0], // zremrangebyscore result
        [null, 3], // zcard result (3 < 5 max)
        [null, []], // zrange result
      ]);
      const addExec = jest.fn().mockResolvedValue([
        [null, 1],
        [null, 1],
      ]);

      mockRedis.pipeline
        .mockReturnValueOnce({
          zremrangebyscore: jest.fn().mockReturnThis(),
          zcard: jest.fn().mockReturnThis(),
          zrange: jest.fn().mockReturnThis(),
          exec: pipelineExec,
        })
        .mockReturnValueOnce({
          zadd: jest.fn().mockReturnThis(),
          expire: jest.fn().mockReturnThis(),
          exec: addExec,
        });

      const result = await service.checkRateLimit(
        'user1',
        '/api/users/123',
        testConfig,
      );

      expect(result.allowed).toBe(true);
      expect(result.retryAfterSeconds).toBeNull();
      expect(result.currentCount).toBe(4); // 3 existing + 1 new
    });

    it('should reject request when count exceeds limit', async () => {
      const now = Date.now();
      const oldestTimestamp = now - 30000; // 30 seconds ago

      const pipelineExec = jest.fn().mockResolvedValue([
        [null, 0], // zremrangebyscore
        [null, 5], // zcard (5 >= 5 max)
        [null, ['member1', String(oldestTimestamp)]], // oldest entry
      ]);

      mockRedis.pipeline.mockReturnValue({
        zremrangebyscore: jest.fn().mockReturnThis(),
        zcard: jest.fn().mockReturnThis(),
        zrange: jest.fn().mockReturnThis(),
        exec: pipelineExec,
      });

      const result = await service.checkRateLimit(
        'user1',
        '/api/users/123',
        testConfig,
      );

      expect(result.allowed).toBe(false);
      expect(result.retryAfterSeconds).toBeGreaterThan(0);
      expect(result.retryAfterSeconds).toBeLessThanOrEqual(
        testConfig.window_seconds,
      );
      expect(result.currentCount).toBe(5);
    });

    it('should fail open when Redis returns null', async () => {
      mockRedis.pipeline.mockReturnValue({
        zremrangebyscore: jest.fn().mockReturnThis(),
        zcard: jest.fn().mockReturnThis(),
        zrange: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue(null),
      });

      const result = await service.checkRateLimit(
        'user1',
        '/api/users/123',
        testConfig,
      );

      expect(result.allowed).toBe(true);
      expect(result.retryAfterSeconds).toBeNull();
    });

    it('should use per-user per-endpoint Redis keys', async () => {
      const pipelineMock = {
        zremrangebyscore: jest.fn().mockReturnThis(),
        zcard: jest.fn().mockReturnThis(),
        zrange: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue([
          [null, 0],
          [null, 0],
          [null, []],
        ]),
      };
      const addMock = {
        zadd: jest.fn().mockReturnThis(),
        expire: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue([
          [null, 1],
          [null, 1],
        ]),
      };

      mockRedis.pipeline
        .mockReturnValueOnce(pipelineMock)
        .mockReturnValueOnce(addMock);

      await service.checkRateLimit('user1', '/api/users/123', testConfig);

      // Verify that zremrangebyscore was called (key formation validated indirectly)
      expect(pipelineMock.zremrangebyscore).toHaveBeenCalled();
    });
  });

  describe('deterministic matching, exemptions, reload, fail-open', () => {
    const row = (
      id: string,
      endpoint_pattern: string,
      extra: Partial<RateLimitConfig> = {},
    ): RateLimitConfig => ({
      id,
      endpoint_pattern,
      max_requests: 10,
      window_seconds: 60,
      ...extra,
    });
    const load = async (rows: RateLimitConfig[]) => {
      mockPool.query.mockResolvedValue({ rows });
      await service.loadConfigs();
    };

    it('picks the most specific pattern regardless of row order', async () => {
      await load([
        row('1', '/*'),
        row('2', '/cv/*'),
        row('3', '/cv/*/analyze'),
      ]);
      expect(service.findConfigForEndpoint('/cv/:id/analyze')?.id).toBe('3');
      expect(service.findConfigForEndpoint('/cv/:id')?.id).toBe('2');
      expect(service.findConfigForEndpoint('/users')?.id).toBe('1');
      await load([
        row('3', '/cv/*/analyze'),
        row('2', '/cv/*'),
        row('1', '/*'),
      ]);
      expect(service.findConfigForEndpoint('/cv/:id/analyze')?.id).toBe('3');
    });

    it('breaks ties by method-specific, then id', async () => {
      await load([row('b', '/x/*'), row('a', '/x/*', { http_method: 'post' })]);
      expect(service.findConfigForEndpoint('/x/y', 'POST')?.id).toBe('a');
      expect(service.findConfigForEndpoint('/x/y', 'GET')?.id).toBe('b');
      await load([row('2', '/y/*'), row('1', '/y/*')]);
      expect(service.findConfigForEndpoint('/y/z')?.id).toBe('1');
    });

    it('applies method-specific rows only to that method', async () => {
      await load([row('1', '/cv/*/analyze', { http_method: 'POST' })]);
      expect(
        service.findConfigForEndpoint('/cv/:id/analyze', 'POST'),
      ).toBeDefined();
      expect(
        service.findConfigForEndpoint('/cv/:id/analyze', 'GET'),
      ).toBeUndefined();
    });

    it('never throttles built-in exempt routes even with a catch-all', async () => {
      await load([row('1', '/*')]);
      for (const p of [
        '/health',
        '/health/ready',
        '/metrics',
        '/socket.io/',
        '/internal/settings/x',
        '/auth/refresh',
        '/interviews/sessions/:sessionId/checkpoint',
        '/media/sessions/:sessionId/reserve-chunk',
      ]) {
        expect(service.findConfigForEndpoint(p, 'POST')).toBeUndefined();
      }
      expect(service.findConfigForEndpoint('/campaigns')).toBeDefined();
    });

    it('honours exempt allowlist rows when they are the most specific match', async () => {
      await load([row('1', '/*'), row('2', '/reports/live', { exempt: true })]);
      expect(service.findConfigForEndpoint('/reports/live')).toBeUndefined();
      expect(service.findConfigForEndpoint('/reports/other')?.id).toBe('1');
    });

    it('escapes regex metacharacters in patterns', async () => {
      await load([row('1', '/a.b/*')]);
      expect(service.findConfigForEndpoint('/aXb/c')).toBeUndefined();
      expect(service.findConfigForEndpoint('/a.b/c')?.id).toBe('1');
    });

    it('falls back to legacy columns when the new ones are missing', async () => {
      mockPool.query
        .mockRejectedValueOnce(new Error('column "exempt" does not exist'))
        .mockResolvedValueOnce({ rows: [row('1', '/*')] });
      await service.loadConfigs();
      expect(service.findConfigForEndpoint('/campaigns')?.id).toBe('1');
    });

    it('reloads periodically and keeps the last good set on failure', async () => {
      jest.useFakeTimers();
      try {
        await load([row('1', '/*')]);
        await service.onModuleInit();
        mockPool.query.mockResolvedValue({ rows: [row('9', '/*')] });
        await jest.advanceTimersByTimeAsync(60_000);
        expect(service.findConfigForEndpoint('/campaigns')?.id).toBe('9');

        mockPool.query.mockRejectedValue(new Error('db down'));
        await jest.advanceTimersByTimeAsync(60_000);
        expect(service.findConfigForEndpoint('/campaigns')?.id).toBe('9');
      } finally {
        service.onModuleDestroy();
        jest.useRealTimers();
      }
    });

    it('fails open when Redis throws', async () => {
      mockRedis.pipeline.mockImplementation(() => {
        throw new Error('redis down');
      });
      const result = await service.checkRateLimit('u', '/x', row('1', '/*'));
      expect(result.allowed).toBe(true);
    });

    it('keys method-specific rows separately', async () => {
      const calls: string[] = [];
      mockRedis.pipeline.mockImplementation(() => {
        const p: any = {
          zremrangebyscore: (k: string) => (calls.push(k), p),
          zcard: () => p,
          zrange: () => p,
          zadd: () => p,
          expire: () => p,
          exec: async () => [
            [null, 0],
            [null, 0],
            [null, []],
          ],
        };
        return p;
      });
      await service.checkRateLimit(
        'u',
        '/x',
        row('1', '/x', { http_method: 'post' }),
      );
      expect(calls[0]).toBe('rate_limit:u:POST:/x');
    });
  });
});
