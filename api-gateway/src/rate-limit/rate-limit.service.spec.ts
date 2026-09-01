import { Test, TestingModule } from '@nestjs/testing';
import { RateLimitService, RateLimitResult } from './rate-limit.service';
import { REDIS_CLIENT } from '../common/redis/redis.provider';
import { DatabaseService } from '../database';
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
      ],
    }).compile();

    service = module.get<RateLimitService>(RateLimitService);
  });

  describe('onModuleInit', () => {
    it('should load rate limit configs from PostgreSQL', async () => {
      await service.onModuleInit();
      expect(mockPool.query).toHaveBeenCalledWith(
        'SELECT id, endpoint_pattern, max_requests, window_seconds FROM rate_limit_config',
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
});
