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
