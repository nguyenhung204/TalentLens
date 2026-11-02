import * as fc from 'fast-check';
import { Test, TestingModule } from '@nestjs/testing';
import { RateLimitService, RateLimitResult } from '../rate-limit.service';
import { REDIS_CLIENT } from '../../common/redis/redis.provider';
import { DatabaseService, RateLimitConfigRepository } from '../../database';
import { RateLimitConfig } from '../interfaces';

/**
 * Property 15: Sliding Window Rate Limiting
 *
 * For any user and endpoint, if the number of requests within the current sliding window
 * exceeds the configured maximum, the next request SHALL be rejected with a 429 status code
 * and a Retry-After header indicating when the window resets. If the count is within the
 * limit, the request SHALL be allowed. The sliding window SHALL correctly expire requests
 * older than the window duration.
 *
 * **Validates: Requirements 12.1, 12.2, 12.3**
 */
describe('Property 15: Sliding Window Rate Limiting', () => {
  let service: RateLimitService;
  let mockRedis: any;
  let mockPool: any;

  // --- Custom Arbitraries ---

  /** Generates rate limit configs with reasonable bounds */
  const rateLimitConfigArb = fc
    .record({
      maxRequests: fc.integer({ min: 1, max: 100 }),
      windowSeconds: fc.integer({ min: 1, max: 3600 }),
      endpointPattern: fc.constantFrom(
        '/api/users/*',
        '/api/interviews/*',
        '/api/jobs/*',
        '/api/cv/*',
        '/api/login',
      ),
    })
    .map(({ maxRequests, windowSeconds, endpointPattern }) => ({
      id: 'config-1',
      endpoint_pattern: endpointPattern,
      max_requests: maxRequests,
      window_seconds: windowSeconds,
    }));

  /** Generates user IDs */
  const userIdArb = fc.uuid();

  beforeEach(async () => {
    // A fixed clock keeps Redis score calculations and test expectations on the
    // same millisecond boundary. The rate-limit contract is time-relative, so
    // real wall-clock progression must not make this property flaky.
    jest.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000);

    mockRedis = {
      pipeline: jest.fn(),
    };

    mockPool = {
      query: jest.fn().mockResolvedValue({ rows: [] }),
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

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('Requests within limit SHALL be allowed', () => {
    it('should allow any request when current count is below the configured maximum', async () => {
      await fc.assert(
        fc.asyncProperty(
          rateLimitConfigArb,
          userIdArb,
          fc.integer({ min: 0, max: 99 }),
          async (config, userId, rawCount) => {
            // Ensure currentCount is below the limit
            const currentCount = rawCount % config.max_requests;

            // Mock Redis: after ZREMRANGEBYSCORE, ZCARD returns currentCount
            const pipelineExec = jest.fn().mockResolvedValue([
              [null, 0], // zremrangebyscore result
              [null, currentCount], // zcard: count within window
              [null, []], // zrange: oldest entries (not needed when allowed)
            ]);
            const addExec = jest.fn().mockResolvedValue([
              [null, 1], // zadd
              [null, 1], // expire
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
              userId,
              config.endpoint_pattern,
              config,
            );

            // PROPERTY: request SHALL be allowed when count < max
            expect(result.allowed).toBe(true);
            expect(result.retryAfterSeconds).toBeNull();
            expect(result.currentCount).toBe(currentCount + 1);
            expect(result.maxRequests).toBe(config.max_requests);
          },
        ),
        { numRuns: 100 },
      );
    });
  });

  describe('Requests exceeding limit SHALL be rejected with Retry-After', () => {
    it('should reject request with Retry-After when count >= max_requests', async () => {
      await fc.assert(
        fc.asyncProperty(
          rateLimitConfigArb,
          userIdArb,
          fc.integer({ min: 1000, max: 50000 }), // oldestTimestampAgeMs: how old the oldest entry is
          async (config, userId, oldestAgeMs) => {
            const now = Date.now();
            const oldestTimestamp = now - oldestAgeMs;
            const currentCount = config.max_requests; // at the limit

            const pipelineExec = jest.fn().mockResolvedValue([
              [null, 0], // zremrangebyscore
              [null, currentCount], // zcard: at or above limit
              [null, ['member1', String(oldestTimestamp)]], // oldest entry with score
            ]);

            mockRedis.pipeline.mockReturnValue({
              zremrangebyscore: jest.fn().mockReturnThis(),
              zcard: jest.fn().mockReturnThis(),
              zrange: jest.fn().mockReturnThis(),
              exec: pipelineExec,
            });

            const result = await service.checkRateLimit(
              userId,
              config.endpoint_pattern,
              config,
            );

            // PROPERTY: request SHALL be rejected when count >= max
            expect(result.allowed).toBe(false);

            // PROPERTY: Retry-After SHALL be provided and positive
            expect(result.retryAfterSeconds).not.toBeNull();
            expect(result.retryAfterSeconds).toBeGreaterThan(0);

            // PROPERTY: Retry-After SHALL not exceed the window duration
            expect(result.retryAfterSeconds).toBeLessThanOrEqual(
              config.window_seconds,
            );

            // PROPERTY: currentCount correctly reflects the number in the window
            expect(result.currentCount).toBe(currentCount);
            expect(result.maxRequests).toBe(config.max_requests);
          },
        ),
        { numRuns: 100 },
      );
    });

    it('should reject request when count exceeds max by any amount', async () => {
      await fc.assert(
        fc.asyncProperty(
          rateLimitConfigArb,
          userIdArb,
          fc.integer({ min: 1, max: 50 }), // excess above limit
          async (config, userId, excess) => {
            const now = Date.now();
            const currentCount = config.max_requests + excess;
            const oldestTimestamp = now - config.window_seconds * 500; // midway through window

            const pipelineExec = jest.fn().mockResolvedValue([
              [null, 0],
              [null, currentCount],
              [null, ['member1', String(oldestTimestamp)]],
            ]);

            mockRedis.pipeline.mockReturnValue({
              zremrangebyscore: jest.fn().mockReturnThis(),
              zcard: jest.fn().mockReturnThis(),
              zrange: jest.fn().mockReturnThis(),
              exec: pipelineExec,
            });

            const result = await service.checkRateLimit(
              userId,
              config.endpoint_pattern,
              config,
            );

            // PROPERTY: always rejected regardless of how much over the limit
            expect(result.allowed).toBe(false);
            expect(result.retryAfterSeconds).not.toBeNull();
            expect(result.retryAfterSeconds).toBeGreaterThan(0);
          },
        ),
        { numRuns: 100 },
      );
    });
  });

  describe('Sliding window SHALL correctly expire old requests', () => {
    it('should model correct allow/reject based on in-window request timestamps', async () => {
      await fc.assert(
        fc.asyncProperty(
          rateLimitConfigArb,
          userIdArb,
          fc.integer({ min: 0, max: 200 }), // total requests made (including expired ones)
          async (config, userId, totalRequests) => {
            // Simulate: some requests are within the window, some are expired
            // After ZREMRANGEBYSCORE removes expired ones, ZCARD returns only in-window count
            const inWindowCount = totalRequests % (config.max_requests + 5); // vary between 0 and max+4

            const now = Date.now();
            const oldestTimestamp = now - config.window_seconds * 500;

            if (inWindowCount < config.max_requests) {
              // Should be ALLOWED
              const pipelineExec = jest.fn().mockResolvedValue([
                [null, totalRequests - inWindowCount], // zremrangebyscore removed expired entries
                [null, inWindowCount], // zcard: remaining in window
                [null, []], // zrange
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
                userId,
                config.endpoint_pattern,
                config,
              );

              // PROPERTY: if in-window count < max, SHALL be allowed
              expect(result.allowed).toBe(true);
              expect(result.retryAfterSeconds).toBeNull();
            } else {
              // Should be REJECTED
              const pipelineExec = jest.fn().mockResolvedValue([
                [null, totalRequests - inWindowCount],
                [null, inWindowCount],
                [null, ['member1', String(oldestTimestamp)]],
              ]);

              mockRedis.pipeline.mockReturnValue({
                zremrangebyscore: jest.fn().mockReturnThis(),
                zcard: jest.fn().mockReturnThis(),
                zrange: jest.fn().mockReturnThis(),
                exec: pipelineExec,
              });

              const result = await service.checkRateLimit(
                userId,
                config.endpoint_pattern,
                config,
              );

              // PROPERTY: if in-window count >= max, SHALL be rejected
              expect(result.allowed).toBe(false);
              expect(result.retryAfterSeconds).toBeGreaterThan(0);
            }
          },
        ),
        { numRuns: 100 },
      );
    });

    it('should allow requests after all previous requests have expired from window', async () => {
      await fc.assert(
        fc.asyncProperty(
          rateLimitConfigArb,
          userIdArb,
          async (config, userId) => {
            // After window expiry, ZREMRANGEBYSCORE removes everything, ZCARD returns 0
            const pipelineExec = jest.fn().mockResolvedValue([
              [null, config.max_requests], // zremrangebyscore removed all expired
              [null, 0], // zcard: 0 remaining
              [null, []], // zrange: empty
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
              userId,
              config.endpoint_pattern,
              config,
            );

            // PROPERTY: after all requests expire, new request SHALL be allowed
            expect(result.allowed).toBe(true);
            expect(result.retryAfterSeconds).toBeNull();
            expect(result.currentCount).toBe(1); // only the new request
          },
        ),
        { numRuns: 100 },
      );
    });
  });

  describe('Retry-After header correctness', () => {
    it('should compute Retry-After based on when the oldest in-window request expires', async () => {
      await fc.assert(
        fc.asyncProperty(
          rateLimitConfigArb,
          userIdArb,
          fc.integer({ min: 100, max: 59000 }), // how old the oldest entry is (ms)
          async (config, userId, oldestAgeMs) => {
            // Ensure oldestAgeMs is within the window
            const effectiveAgeMs = Math.min(
              oldestAgeMs,
              config.window_seconds * 1000 - 1,
            );
            const now = Date.now();
            const oldestTimestamp = now - effectiveAgeMs;

            const pipelineExec = jest.fn().mockResolvedValue([
              [null, 0],
              [null, config.max_requests], // exactly at limit
              [null, ['member-oldest', String(oldestTimestamp)]],
            ]);

            mockRedis.pipeline.mockReturnValue({
              zremrangebyscore: jest.fn().mockReturnThis(),
              zcard: jest.fn().mockReturnThis(),
              zrange: jest.fn().mockReturnThis(),
              exec: pipelineExec,
            });

            const result = await service.checkRateLimit(
              userId,
              config.endpoint_pattern,
              config,
            );

            expect(result.allowed).toBe(false);

            // PROPERTY: Retry-After SHALL indicate when the window resets
            // The oldest entry expires at: oldestTimestamp + windowSeconds * 1000
            // Retry-After = ceil((expiresAt - now) / 1000)
            const expectedExpiresAt =
              oldestTimestamp + config.window_seconds * 1000;
            const expectedRetryAfter = Math.ceil(
              (expectedExpiresAt - now) / 1000,
            );
            const normalizedExpected =
              expectedRetryAfter <= 0 ? 1 : expectedRetryAfter;

            expect(result.retryAfterSeconds).toBe(normalizedExpected);
          },
        ),
        { numRuns: 100 },
      );
    });

    it('should default Retry-After to window_seconds when oldest entry info is missing', async () => {
      await fc.assert(
        fc.asyncProperty(
          rateLimitConfigArb,
          userIdArb,
          async (config, userId) => {
            // No oldest entries returned (empty array)
            const pipelineExec = jest.fn().mockResolvedValue([
              [null, 0],
              [null, config.max_requests],
              [null, []], // no entries from zrange
            ]);

            mockRedis.pipeline.mockReturnValue({
              zremrangebyscore: jest.fn().mockReturnThis(),
              zcard: jest.fn().mockReturnThis(),
              zrange: jest.fn().mockReturnThis(),
              exec: pipelineExec,
            });

            const result = await service.checkRateLimit(
              userId,
              config.endpoint_pattern,
              config,
            );

            expect(result.allowed).toBe(false);

            // PROPERTY: defaults to full window_seconds as Retry-After
            expect(result.retryAfterSeconds).toBe(config.window_seconds);
          },
        ),
        { numRuns: 50 },
      );
    });
  });

  describe('Boundary: exactly at the limit', () => {
    it('should reject at exactly max_requests (boundary condition)', async () => {
      await fc.assert(
        fc.asyncProperty(
          rateLimitConfigArb,
          userIdArb,
          async (config, userId) => {
            const now = Date.now();
            const oldestTimestamp = now - config.window_seconds * 500;

            // Exactly at the limit (count === max_requests)
            const pipelineExec = jest.fn().mockResolvedValue([
              [null, 0],
              [null, config.max_requests], // exactly at limit
              [null, ['m1', String(oldestTimestamp)]],
            ]);

            mockRedis.pipeline.mockReturnValue({
              zremrangebyscore: jest.fn().mockReturnThis(),
              zcard: jest.fn().mockReturnThis(),
              zrange: jest.fn().mockReturnThis(),
              exec: pipelineExec,
            });

            const result = await service.checkRateLimit(
              userId,
              config.endpoint_pattern,
              config,
            );

            // PROPERTY: exactly at max_requests SHALL be rejected (>= check)
            expect(result.allowed).toBe(false);
          },
        ),
        { numRuns: 50 },
      );
    });

    it('should allow at exactly max_requests minus one', async () => {
      await fc.assert(
        fc.asyncProperty(
          rateLimitConfigArb,
          userIdArb,
          async (config, userId) => {
            // One below the limit
            const pipelineExec = jest.fn().mockResolvedValue([
              [null, 0],
              [null, config.max_requests - 1], // one below limit
              [null, []],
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
              userId,
              config.endpoint_pattern,
              config,
            );

            // PROPERTY: at max_requests - 1, SHALL be allowed
            expect(result.allowed).toBe(true);
            expect(result.currentCount).toBe(config.max_requests);
          },
        ),
        { numRuns: 50 },
      );
    });
  });

  describe('Redis failure: fail-open behavior', () => {
    it('should allow requests when Redis pipeline returns null (fail-open)', async () => {
      await fc.assert(
        fc.asyncProperty(
          rateLimitConfigArb,
          userIdArb,
          async (config, userId) => {
            mockRedis.pipeline.mockReturnValue({
              zremrangebyscore: jest.fn().mockReturnThis(),
              zcard: jest.fn().mockReturnThis(),
              zrange: jest.fn().mockReturnThis(),
              exec: jest.fn().mockResolvedValue(null),
            });

            const result = await service.checkRateLimit(
              userId,
              config.endpoint_pattern,
              config,
            );

            // PROPERTY: on Redis failure, SHALL fail open (allow the request)
            expect(result.allowed).toBe(true);
            expect(result.retryAfterSeconds).toBeNull();
          },
        ),
        { numRuns: 50 },
      );
    });
  });
});
