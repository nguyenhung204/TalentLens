import Redis from 'ioredis';

/**
 * Real-Redis harness for Lua script tests (job 006, B2).
 *
 * Safety: refuses anything but the throwaway `interview-redis-test` container
 * started by `npm run pg:up` (127.0.0.1:56379). FLUSHDB runs only after this
 * guard passed, so the dev Redis (port 6379) can never be wiped from here.
 */
export const REDIS_TEST_PORT = 56379;
export const DEFAULT_REDIS_TEST_URL = `redis://127.0.0.1:${REDIS_TEST_PORT}`;

export function resolveRedisTestUrl(raw?: string): string {
  const url = new URL(
    raw ?? process.env.REDIS_TEST_URL ?? DEFAULT_REDIS_TEST_URL,
  );
  if (url.protocol !== 'redis:') {
    throw new Error(`redis-test refuses protocol "${url.protocol}"`);
  }
  if (!['127.0.0.1', 'localhost'].includes(url.hostname)) {
    throw new Error(`redis-test refuses non-local host "${url.hostname}"`);
  }
  if (Number(url.port) !== REDIS_TEST_PORT) {
    throw new Error(
      `redis-test refuses port "${url.port}" (only ${REDIS_TEST_PORT} is allowed)`,
    );
  }
  return url.toString();
}

/**
 * Connects (no retry, no offline queue) and empties the test database.
 * Rejects when Redis is unreachable, so the calling spec FAILS instead of
 * silently skipping.
 */
export async function createRedisTestClient(): Promise<Redis> {
  const url = resolveRedisTestUrl();
  const redis = new Redis(url, {
    lazyConnect: true,
    connectTimeout: 3_000,
    maxRetriesPerRequest: 0,
    enableOfflineQueue: false,
    retryStrategy: () => null,
  });
  try {
    await redis.connect();
    await redis.ping();
  } catch (error) {
    redis.disconnect();
    throw new Error(
      `redis-test unreachable at ${url} (run npm run pg:up): ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  await redis.flushdb();
  return redis;
}

/** Redis `TIME` in milliseconds (the clock the revocation marker uses). */
export async function redisTimeMs(redis: Redis): Promise<number> {
  const [seconds, micros] = await redis.time();
  return Number(seconds) * 1000 + Math.floor(Number(micros) / 1000);
}
