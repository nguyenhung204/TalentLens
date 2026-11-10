import {
  DEFAULT_REDIS_TEST_URL,
  REDIS_TEST_PORT,
  resolveRedisTestUrl,
} from './redis-setup';
import { DEFAULT_PG_TEST_URL, PG_TEST_PORT, resolvePgTestUrl } from './setup';

describe('pg-test safety guard', () => {
  it('accepts only the throwaway container address', () => {
    expect(resolvePgTestUrl(DEFAULT_PG_TEST_URL)).toContain(
      `:${PG_TEST_PORT}/interview_test`,
    );
  });

  it.each([
    ['dev database port', 'postgres://u:p@127.0.0.1:5432/interview_test'],
    ['wrong database name', `postgres://u:p@127.0.0.1:${PG_TEST_PORT}/interview`],
    ['remote host', 'postgres://u:p@db.example.com:55432/interview_test'],
    ['no port (defaults to 5432)', 'postgres://u:p@127.0.0.1/interview_test'],
  ])('refuses %s', (_label, url) => {
    expect(() => resolvePgTestUrl(url)).toThrow(/pg-test refuses/);
  });
});

describe('redis-test safety guard (job 006)', () => {
  it('accepts only the throwaway container address', () => {
    expect(resolveRedisTestUrl(DEFAULT_REDIS_TEST_URL)).toBe(
      `redis://127.0.0.1:${REDIS_TEST_PORT}`,
    );
    expect(REDIS_TEST_PORT).toBe(56379);
  });

  it.each([
    ['dev Redis port', 'redis://127.0.0.1:6379'],
    ['no port (defaults to 6379)', 'redis://127.0.0.1'],
    ['remote host', `redis://cache.example.com:${REDIS_TEST_PORT}`],
    ['compose service name', `redis://redis:${REDIS_TEST_PORT}`],
    ['TLS / other protocol', `rediss://127.0.0.1:${REDIS_TEST_PORT}`],
  ])('refuses %s', (_label, url) => {
    expect(() => resolveRedisTestUrl(url)).toThrow(/redis-test refuses/);
  });
});
