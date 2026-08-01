import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fc from 'fast-check';
import {
  apiFetch,
  endSession,
  fetchSession,
  refreshSession,
} from '@/lib/api-client';

/**
 * Property-based tests for cookie-based session management.
 * Feature: full-frontend-platform
 *
 * Tokens live in httpOnly cookies, so the invariants shifted from "a token
 * round-trips through storage" to "no token is ever observable from JS".
 */

const USER = { id: 'u1', email: 'a@b.co', roles: ['candidate'] };

/** Realistic API paths: 1-3 lowercase segments with a leading slash. */
const pathArb = fc
  .array(fc.stringMatching(/^[a-z][a-z0-9-]{0,10}$/), {
    minLength: 1,
    maxLength: 3,
  })
  .map((segments) => '/' + segments.join('/'))
  .filter((path) => !path.startsWith('/auth/'));

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status });
}

describe('Property 1: No token is observable from JavaScript', () => {
  /**
   * Validates: Requirements 1.3
   *
   * For any sequence of API calls and session refreshes, no access or refresh
   * token SHALL be written to localStorage or sessionStorage, and the client
   * SHALL expose no API for reading one.
   */

  let mockFetch: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    mockFetch = vi.fn();
    vi.stubGlobal('fetch', mockFetch);
    localStorage.clear();
    sessionStorage.clear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('never writes token material to web storage, whatever the API returns', async () => {
    const tokenLikeArb = fc.stringMatching(/^[A-Za-z0-9._-]{8,60}$/);

    await fc.assert(
      fc.asyncProperty(pathArb, tokenLikeArb, async (path, tokenLike) => {
        mockFetch.mockReset();
        localStorage.clear();
        sessionStorage.clear();

        // Even if a server mistakenly echoes tokens, nothing is persisted.
        mockFetch.mockResolvedValue(
          jsonResponse({
            user: USER,
            accessToken: tokenLike,
            refreshToken: tokenLike,
          }),
        );

        await apiFetch(path);
        await refreshSession();
        await fetchSession();

        expect(localStorage.length).toBe(0);
        expect(sessionStorage.length).toBe(0);
      }),
      { numRuns: 100 },
    );
  });

  it('exposes no getter that could hand a token to JavaScript', async () => {
    const client = await import('@/lib/api-client');

    for (const name of [
      'getToken',
      'setToken',
      'getRefreshToken',
      'setRefreshToken',
      'clearTokens',
    ]) {
      expect(client).not.toHaveProperty(name);
    }
  });
});

describe('Property 4: Token refresh attempted on 401', () => {
  /**
   * Validates: Requirements 4.1
   *
   * For any API path, when apiFetch receives a 401 the function SHALL POST to
   * `/auth/refresh` with credentials and without a request body, because the
   * refresh token travels in the cookie.
   */

  let mockFetch: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    mockFetch = vi.fn();
    vi.stubGlobal('fetch', mockFetch);
    Object.defineProperty(window, 'location', {
      value: { href: '', pathname: '/test' },
      writable: true,
      configurable: true,
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('POSTs to /auth/refresh with no body after any 401', async () => {
    await fc.assert(
      fc.asyncProperty(pathArb, async (path) => {
        mockFetch.mockReset();

        mockFetch
          .mockResolvedValueOnce(jsonResponse({ message: 'Unauthorized' }, 401))
          .mockResolvedValueOnce(jsonResponse({ message: 'Refresh failed' }, 401));

        await apiFetch(path);

        expect(mockFetch).toHaveBeenCalledTimes(2);
        const [url, init] = mockFetch.mock.calls[1];
        expect(url).toContain('/auth/refresh');
        expect(init.method).toBe('POST');
        expect(init.body).toBeUndefined();
        expect(init.credentials).toBe('include');
      }),
      { numRuns: 100 },
    );
  });
});

describe('Property 5: Original request replayed after successful refresh', () => {
  /**
   * Validates: Requirements 4.2
   *
   * For any request that receives a 401 and then refreshes successfully,
   * apiFetch SHALL replay the original path, method and body exactly once,
   * relying on the rotated cookie rather than any header.
   */

  let mockFetch: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    mockFetch = vi.fn();
    vi.stubGlobal('fetch', mockFetch);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('replays the same path, method and body with credentials', async () => {
    const methodArb = fc.constantFrom('GET', 'POST', 'PUT', 'PATCH');
    const bodyArb = fc.option(fc.json(), { nil: undefined });

    await fc.assert(
      fc.asyncProperty(
        pathArb,
        methodArb,
        bodyArb,
        async (path, method, body) => {
          mockFetch.mockReset();

          mockFetch
            .mockResolvedValueOnce(jsonResponse({ message: 'Unauthorized' }, 401))
            .mockResolvedValueOnce(jsonResponse({ user: USER }))
            .mockResolvedValueOnce(jsonResponse({ data: 'ok' }));

          const requestInit: RequestInit =
            method === 'GET' ? { method } : { method, body };
          await apiFetch(path, requestInit);

          expect(mockFetch).toHaveBeenCalledTimes(3);
          const [firstUrl, firstInit] = mockFetch.mock.calls[0];
          const [retryUrl, retryInit] = mockFetch.mock.calls[2];

          expect(retryUrl).toBe(firstUrl);
          expect(retryInit.method).toBe(firstInit.method);
          expect(retryInit.body).toBe(firstInit.body);
          expect(retryInit.credentials).toBe('include');
          expect(new Headers(retryInit.headers).get('Authorization')).toBeNull();
        },
      ),
      { numRuns: 100 },
    );
  });

  it('retries at most once, so a still-401 reply is returned as-is', async () => {
    await fc.assert(
      fc.asyncProperty(pathArb, async (path) => {
        mockFetch.mockReset();

        mockFetch
          .mockResolvedValueOnce(jsonResponse({}, 401))
          .mockResolvedValueOnce(jsonResponse({ user: USER }))
          .mockResolvedValueOnce(jsonResponse({}, 401));

        const response = await apiFetch(path);

        expect(response.status).toBe(401);
        expect(mockFetch).toHaveBeenCalledTimes(3);
      }),
      { numRuns: 50 },
    );
  });
});

describe('Property 6: Failed refresh sends the user to login', () => {
  /**
   * Validates: Requirements 4.3
   *
   * For any error status from the refresh endpoint, apiFetch SHALL redirect to
   * `/login` and SHALL leave no token behind in web storage. Clearing the
   * cookies themselves is the server's job, since they are httpOnly.
   */

  let mockFetch: ReturnType<typeof vi.fn>;
  let locationMock: { href: string; pathname: string };

  beforeEach(() => {
    mockFetch = vi.fn();
    vi.stubGlobal('fetch', mockFetch);
    locationMock = { href: '', pathname: '/test' };
    Object.defineProperty(window, 'location', {
      value: locationMock,
      writable: true,
      configurable: true,
    });
    localStorage.clear();
    sessionStorage.clear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('redirects to /login for any refresh error status', async () => {
    const errorStatusArb = fc.integer({ min: 400, max: 599 });

    await fc.assert(
      fc.asyncProperty(
        pathArb,
        errorStatusArb,
        async (path, errorStatus) => {
          mockFetch.mockReset();
          locationMock.href = '';
          localStorage.clear();
          sessionStorage.clear();

          mockFetch
            .mockResolvedValueOnce(jsonResponse({}, 401))
            .mockResolvedValueOnce(jsonResponse({}, errorStatus));

          await apiFetch(path);

          expect(locationMock.href).toBe('/login');
          expect(localStorage.length).toBe(0);
        },
      ),
      { numRuns: 100 },
    );
  });

  it('remembers the current path so login can return the user there', async () => {
    await fc.assert(
      fc.asyncProperty(pathArb, async (path) => {
        mockFetch.mockReset();
        sessionStorage.clear();
        locationMock.pathname = path;

        mockFetch
          .mockResolvedValueOnce(jsonResponse({}, 401))
          .mockResolvedValueOnce(jsonResponse({}, 401));

        await apiFetch(path);

        expect(sessionStorage.getItem('redirect_after_login')).toBe(path);
      }),
      { numRuns: 50 },
    );
  });
});

describe('Property 20: Logout revokes the session server-side', () => {
  /**
   * Validates: Requirements 14.5
   *
   * Signing out SHALL always POST to `/auth/logout` so the refresh token is
   * deleted from Redis and both cookies are cleared, and SHALL resolve even
   * when that request fails, so the user is never trapped in a session.
   */

  let mockFetch: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    mockFetch = vi.fn();
    vi.stubGlobal('fetch', mockFetch);
    localStorage.clear();
    sessionStorage.clear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('always posts to /auth/logout with credentials, for any server reply', async () => {
    const statusArb = fc.constantFrom(200, 204, 400, 401, 500);

    await fc.assert(
      fc.asyncProperty(statusArb, async (status) => {
        mockFetch.mockReset();
        mockFetch.mockResolvedValue(
          status === 204
            ? new Response(null, { status })
            : jsonResponse({}, status),
        );

        await endSession();

        expect(mockFetch).toHaveBeenCalledTimes(1);
        const [url, init] = mockFetch.mock.calls[0];
        expect(url).toContain('/auth/logout');
        expect(init.method).toBe('POST');
        expect(init.credentials).toBe('include');
        expect(localStorage.length).toBe(0);
      }),
      { numRuns: 50 },
    );
  });

  it('resolves even when the logout request throws', async () => {
    await fc.assert(
      fc.asyncProperty(fc.string({ minLength: 1, maxLength: 20 }), async (msg) => {
        mockFetch.mockReset();
        mockFetch.mockRejectedValue(new Error(msg));

        await expect(endSession()).resolves.toBeUndefined();
      }),
      { numRuns: 50 },
    );
  });
});
