import * as fc from 'fast-check';
import { Test, TestingModule } from '@nestjs/testing';
import { RateLimitService } from '../rate-limit.service';
import { REDIS_CLIENT } from '../../common/redis/redis.provider';
import { DatabaseService, RateLimitConfigRepository } from '../../database';
import { RateLimitConfig } from '../interfaces';

/**
 * Property 16: Rate Limit Isolation
 *
 * For any two distinct users or two distinct endpoints, the rate limit counter
 * for one SHALL be completely independent of the other. Requests from user A
 * SHALL never affect the rate limit state of user B, and requests to endpoint X
 * SHALL never affect the rate limit state of endpoint Y for the same user.
 *
 * **Validates: Requirements 12.4**
 */
describe('Property 16: Rate Limit Isolation', () => {
  /**
   * In-memory mock Redis that simulates sorted set behavior.
   * This allows us to verify isolation without a real Redis connection.
   */
  function createMockRedis() {
    const store: Map<string, Map<string, number>> = new Map();

    function getSortedSet(key: string): Map<string, number> {
      if (!store.has(key)) {
        store.set(key, new Map());
      }
      return store.get(key)!;
    }

    const mockRedis = {
      pipeline: () => {
        const commands: Array<{
          cmd: string;
          args: any[];
        }> = [];

        const pipelineObj = {
          zremrangebyscore: (...args: any[]) => {
            commands.push({ cmd: 'zremrangebyscore', args });
            return pipelineObj;
          },
          zcard: (...args: any[]) => {
            commands.push({ cmd: 'zcard', args });
            return pipelineObj;
          },
          zrange: (...args: any[]) => {
            commands.push({ cmd: 'zrange', args });
            return pipelineObj;
          },
          zadd: (...args: any[]) => {
            commands.push({ cmd: 'zadd', args });
            return pipelineObj;
          },
          expire: (...args: any[]) => {
            commands.push({ cmd: 'expire', args });
            return pipelineObj;
          },
          exec: async () => {
            const results: Array<[null, any]> = [];

            for (const { cmd, args } of commands) {
              switch (cmd) {
                case 'zremrangebyscore': {
                  const [key, _min, maxScore] = args;
                  const set = getSortedSet(key);
                  const threshold =
                    typeof maxScore === 'string'
                      ? parseFloat(maxScore)
                      : maxScore;
                  for (const [member, score] of set.entries()) {
                    if (score <= threshold) {
                      set.delete(member);
                    }
                  }
                  results.push([null, 0]);
                  break;
                }
                case 'zcard': {
                  const [key] = args;
                  const set = getSortedSet(key);
                  results.push([null, set.size]);
                  break;
                }
                case 'zrange': {
                  const [key] = args;
                  const set = getSortedSet(key);
                  // Return the member with lowest score
                  const entries = [...set.entries()].sort(
                    (a, b) => a[1] - b[1],
                  );
                  if (entries.length > 0) {
                    results.push([
                      null,
                      [entries[0][0], String(entries[0][1])],
                    ]);
                  } else {
                    results.push([null, []]);
                  }
                  break;
                }
                case 'zadd': {
                  const [key, score, member] = args;
                  const set = getSortedSet(key);
                  set.set(member, score);
                  results.push([null, 1]);
                  break;
                }
                case 'expire': {
                  results.push([null, 1]);
                  break;
                }
                default:
                  results.push([null, 0]);
              }
            }

            return results;
          },
        };

        return pipelineObj;
      },
      _store: store,
    };

    return mockRedis;
  }

  // --- Custom Arbitraries ---

  /** Generates realistic user IDs (UUIDs) */
  const userIdArb = fc.uuid();

  /** Generates realistic endpoint patterns */
  const endpointPatternArb = fc.constantFrom(
    '/api/users/*',
    '/api/interviews/*',
    '/api/sessions/*',
    '/api/jobs/*',
    '/api/cv/*',
    '/api/auth/login',
    '/api/auth/refresh',
    '/api/health',
    '/api/analytics/*',
    '/api/files/*',
  );

  /** Generates a pair of distinct user IDs */
  const distinctUserPairArb = fc
    .tuple(userIdArb, userIdArb)
    .filter(([a, b]) => a !== b);

  /** Generates a pair of distinct endpoint patterns */
  const distinctEndpointPairArb = fc
    .tuple(endpointPatternArb, endpointPatternArb)
    .filter(([a, b]) => a !== b);

  /** Generates a rate limit config with reasonable bounds */
  const rateLimitConfigArb = fc
    .record({
      max_requests: fc.integer({ min: 1, max: 100 }),
      window_seconds: fc.integer({ min: 10, max: 3600 }),
    })
    .map(({ max_requests, window_seconds }) => ({
      id: 'test-config',
      endpoint_pattern: '', // will be set per-test
      max_requests,
      window_seconds,
    }));

  /** Generates a request count (number of times to hit the endpoint) */
  const requestCountArb = fc.integer({ min: 1, max: 20 });

  // --- Helper ---

  async function createService(mockRedis: any) {
    const mockPool = {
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

    return module.get<RateLimitService>(RateLimitService);
  }

  // --- Property Tests ---

  it('requests from user A should never affect the rate limit counter of user B on the same endpoint', async () => {
    await fc.assert(
      fc.asyncProperty(
        distinctUserPairArb,
        rateLimitConfigArb,
        requestCountArb,
        async ([userA, userB], baseConfig, requestCount) => {
          const mockRedis = createMockRedis();
          const service = await createService(mockRedis);

          const endpointPattern = '/api/users/*';
          const config: RateLimitConfig = {
            ...baseConfig,
            endpoint_pattern: endpointPattern,
            // Use a high limit so we can track counts without hitting the cap
            max_requests: requestCount + 10,
          };

          // Make requests from user A
          for (let i = 0; i < requestCount; i++) {
            await service.checkRateLimit(userA, '/api/users/123', config);
          }

          // Check user B's state - should have zero requests counted
          const userBResult = await service.checkRateLimit(
            userB,
            '/api/users/123',
            config,
          );

          // User B's counter should be independent: it should be at 1
          // (the checkRateLimit call we just made above)
          expect(userBResult.allowed).toBe(true);
          expect(userBResult.currentCount).toBe(1);

          // Verify Redis keys are different
          const keyA = `rate_limit:${userA}:${endpointPattern}`;
          const keyB = `rate_limit:${userB}:${endpointPattern}`;
          expect(keyA).not.toBe(keyB);

          // Verify user A's sorted set has requestCount entries
          const storeA = mockRedis._store.get(keyA);
          expect(storeA?.size).toBe(requestCount);

          // Verify user B's sorted set only has 1 entry (the check we just did)
          const storeB = mockRedis._store.get(keyB);
          expect(storeB?.size).toBe(1);
        },
      ),
      { numRuns: 100 },
    );
  });

  it('requests to endpoint X should never affect the rate limit counter of endpoint Y for the same user', async () => {
    await fc.assert(
      fc.asyncProperty(
        userIdArb,
        distinctEndpointPairArb,
        rateLimitConfigArb,
        requestCountArb,
        async (userId, [endpointX, endpointY], baseConfig, requestCount) => {
          const mockRedis = createMockRedis();
          const service = await createService(mockRedis);

          const configX: RateLimitConfig = {
            ...baseConfig,
            endpoint_pattern: endpointX,
            max_requests: requestCount + 10,
          };

          const configY: RateLimitConfig = {
            ...baseConfig,
            endpoint_pattern: endpointY,
            max_requests: requestCount + 10,
          };

          // Make requests to endpoint X from the same user
          for (let i = 0; i < requestCount; i++) {
            await service.checkRateLimit(userId, endpointX, configX);
          }

          // Check endpoint Y's state for the same user
          const endpointYResult = await service.checkRateLimit(
            userId,
            endpointY,
            configY,
          );

          // Endpoint Y's counter should be independent: only 1 (our check)
          expect(endpointYResult.allowed).toBe(true);
          expect(endpointYResult.currentCount).toBe(1);

          // Verify Redis keys are different
          const keyX = `rate_limit:${userId}:${endpointX}`;
          const keyY = `rate_limit:${userId}:${endpointY}`;
          expect(keyX).not.toBe(keyY);

          // Verify endpoint X's sorted set has requestCount entries
          const storeX = mockRedis._store.get(keyX);
          expect(storeX?.size).toBe(requestCount);

          // Verify endpoint Y's sorted set only has 1 entry
          const storeY = mockRedis._store.get(keyY);
          expect(storeY?.size).toBe(1);
        },
      ),
      { numRuns: 100 },
    );
  });

  it('rate limiting user A on endpoint X should not prevent user B from accessing the same endpoint', async () => {
    await fc.assert(
      fc.asyncProperty(
        distinctUserPairArb,
        rateLimitConfigArb,
        async ([userA, userB], baseConfig) => {
          const mockRedis = createMockRedis();
          const service = await createService(mockRedis);

          const endpointPattern = '/api/interviews/*';
          const config: RateLimitConfig = {
            ...baseConfig,
            endpoint_pattern: endpointPattern,
            max_requests: 3, // small limit to easily exhaust
          };

          // Exhaust user A's rate limit
          for (let i = 0; i < config.max_requests; i++) {
            await service.checkRateLimit(userA, '/api/interviews/1', config);
          }

          // Verify user A is now rate limited
          const userAResult = await service.checkRateLimit(
            userA,
            '/api/interviews/1',
            config,
          );
          expect(userAResult.allowed).toBe(false);

          // User B should still be able to make requests
          const userBResult = await service.checkRateLimit(
            userB,
            '/api/interviews/1',
            config,
          );
          expect(userBResult.allowed).toBe(true);
          expect(userBResult.currentCount).toBe(1);
        },
      ),
      { numRuns: 100 },
    );
  });

  it('rate limiting a user on endpoint X should not affect their access to endpoint Y', async () => {
    await fc.assert(
      fc.asyncProperty(
        userIdArb,
        distinctEndpointPairArb,
        rateLimitConfigArb,
        async (userId, [endpointX, endpointY], baseConfig) => {
          const mockRedis = createMockRedis();
          const service = await createService(mockRedis);

          const configX: RateLimitConfig = {
            ...baseConfig,
            endpoint_pattern: endpointX,
            max_requests: 3,
          };

          const configY: RateLimitConfig = {
            ...baseConfig,
            endpoint_pattern: endpointY,
            max_requests: 3,
          };

          // Exhaust rate limit on endpoint X
          for (let i = 0; i < configX.max_requests; i++) {
            await service.checkRateLimit(userId, endpointX, configX);
          }

          // Verify endpoint X is rate limited
          const resultX = await service.checkRateLimit(
            userId,
            endpointX,
            configX,
          );
          expect(resultX.allowed).toBe(false);

          // Endpoint Y should still allow requests
          const resultY = await service.checkRateLimit(
            userId,
            endpointY,
            configY,
          );
          expect(resultY.allowed).toBe(true);
          expect(resultY.currentCount).toBe(1);
        },
      ),
      { numRuns: 100 },
    );
  });

  it('the Redis key structure ensures isolation via unique user+endpoint combinations', () => {
    fc.assert(
      fc.property(
        fc.array(fc.tuple(userIdArb, endpointPatternArb), {
          minLength: 2,
          maxLength: 10,
        }),
        (userEndpointPairs) => {
          // Generate all Redis keys for the given user+endpoint pairs
          const keys = userEndpointPairs.map(
            ([userId, endpoint]) => `rate_limit:${userId}:${endpoint}`,
          );

          // For any two different user+endpoint pairs, their keys should differ
          for (let i = 0; i < keys.length; i++) {
            for (let j = i + 1; j < keys.length; j++) {
              const [userI, endpointI] = userEndpointPairs[i];
              const [userJ, endpointJ] = userEndpointPairs[j];

              // If user or endpoint differs, keys must differ
              if (userI !== userJ || endpointI !== endpointJ) {
                expect(keys[i]).not.toBe(keys[j]);
              }
            }
          }
        },
      ),
      { numRuns: 200 },
    );
  });
});
