import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fc from 'fast-check';
import { apiFetch, endSession, fetchSession, refreshSession } from '@/lib/api-client';

/**
 * Property 11: REST requests authenticate with the httpOnly session cookie
 *
 * Validates: Requirements 10.2
 *
 * Every REST request the frontend makes SHALL be sent with
 * `credentials: 'include'` so the browser attaches the httpOnly `access_token`
 * cookie, and SHALL NOT carry an `Authorization` header — the frontend has no
 * access to the token and therefore cannot construct one.
 */
describe('Property 11: REST requests authenticate with the session cookie', () => {
  let mockFetch: ReturnType<typeof vi.fn>;

  /** Realistic API paths outside /auth, where the 401-refresh flow applies. */
  const pathArb = fc
    .array(fc.stringMatching(/^[a-z][a-z0-9-]{0,10}$/), {
      minLength: 1,
      maxLength: 4,
    })
    .map((segments) => '/' + segments.join('/'))
    .filter((path) => !path.startsWith('/auth/'));

  const methodArb = fc.constantFrom(
    'GET',
    'POST',
    'PUT',
    'PATCH',
    'DELETE',
    undefined,
  );

  beforeEach(() => {
    mockFetch = vi
      .fn()
      .mockResolvedValue(new Response(JSON.stringify({}), { status: 200 }));
    vi.stubGlobal('fetch', mockFetch);
    localStorage.clear();
    sessionStorage.clear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('for any path and method, the request opts into credentials', async () => {
    await fc.assert(
      fc.asyncProperty(pathArb, methodArb, async (path, method) => {
        mockFetch.mockClear();
        mockFetch.mockResolvedValue(
          new Response(JSON.stringify({}), { status: 200 }),
        );

        await apiFetch(path, method ? { method } : undefined);

        expect(mockFetch).toHaveBeenCalledTimes(1);
        const [, options] = mockFetch.mock.calls[0];
        expect(options.credentials).toBe('include');
      }),
      { numRuns: 100 },
    );
  });

  it('never attaches an Authorization header, for any path and method', async () => {
    await fc.assert(
      fc.asyncProperty(pathArb, methodArb, async (path, method) => {
        mockFetch.mockClear();
        mockFetch.mockResolvedValue(
          new Response(JSON.stringify({}), { status: 200 }),
        );

        await apiFetch(path, method ? { method } : undefined);

        const [, options] = mockFetch.mock.calls[0];
        const headers = new Headers(options.headers);
        expect(headers.get('Authorization')).toBeNull();
        expect(headers.get('authorization')).toBeNull();
      }),
      { numRuns: 100 },
    );
  });

  it('preserves caller-supplied headers without injecting auth', async () => {
    const headerNameArb = fc.constantFrom(
      'Content-Type',
      'X-Request-Id',
      'Accept-Language',
    );
    const headerValueArb = fc.stringMatching(/^[A-Za-z0-9/;=+.-]{1,30}$/);

    await fc.assert(
      fc.asyncProperty(
        pathArb,
        headerNameArb,
        headerValueArb,
        async (path, name, value) => {
          mockFetch.mockClear();
          mockFetch.mockResolvedValue(
            new Response(JSON.stringify({}), { status: 200 }),
          );

          await apiFetch(path, { headers: { [name]: value } });

          const [, options] = mockFetch.mock.calls[0];
          const headers = new Headers(options.headers);
          expect(headers.get(name)).toBe(value);
          expect(headers.get('Authorization')).toBeNull();
        },
      ),
      { numRuns: 100 },
    );
  });

  it('targets the configured API base URL for any path', async () => {
    await fc.assert(
      fc.asyncProperty(pathArb, async (path) => {
        mockFetch.mockClear();
        mockFetch.mockResolvedValue(
          new Response(JSON.stringify({}), { status: 200 }),
        );

        await apiFetch(path);

        expect(mockFetch.mock.calls[0][0]).toBe(
          `http://localhost:3001${path}`,
        );
      }),
      { numRuns: 100 },
    );
  });

  it('applies the same credential rule to every session endpoint', async () => {
    const sessionCall = fc.constantFrom<
      ['refreshSession' | 'fetchSession' | 'endSession', string]
    >(
      ['refreshSession', '/auth/refresh'],
      ['fetchSession', '/auth/me'],
      ['endSession', '/auth/logout'],
    );

    await fc.assert(
      fc.asyncProperty(sessionCall, async ([name, expectedPath]) => {
        mockFetch.mockClear();
        mockFetch.mockResolvedValue(
          new Response(JSON.stringify({ user: null }), { status: 200 }),
        );

        if (name === 'refreshSession') await refreshSession();
        if (name === 'fetchSession') await fetchSession();
        if (name === 'endSession') await endSession();

        const [url, options] = mockFetch.mock.calls[0];
        expect(url).toBe(`http://localhost:3001${expectedPath}`);
        expect(options.credentials).toBe('include');
        expect(new Headers(options.headers).get('Authorization')).toBeNull();
      }),
      { numRuns: 60 },
    );
  });
});
