import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fc from 'fast-check';
import {
  getToken,
  setToken,
  getRefreshToken,
  setRefreshToken,
  clearTokens,
  apiFetch,
} from '@/lib/api-client';

/**
 * Property-based tests for token management.
 * Feature: full-frontend-platform
 */

describe('Property 1: Token storage round-trip', () => {
  /**
   * Validates: Requirements 1.3
   *
   * For any valid non-empty token string, calling setToken(token)
   * followed by getToken() SHALL return the exact same token string.
   */

  beforeEach(() => {
    // Clear module-level state by clearing tokens
    clearTokens();
  });

  it('setToken followed by getToken returns the exact same token string', () => {
    fc.assert(
      fc.property(fc.string({ minLength: 1 }), (token) => {
        setToken(token);
        const retrieved = getToken();
        expect(retrieved).toBe(token);
      }),
      { numRuns: 100 },
    );
  });
});

describe('Property 4: Token refresh attempted on 401', () => {
  /**
   * Validates: Requirements 4.1
   *
   * For any API path and request options, when apiFetch receives a 401 response
   * and a refresh token is stored, the function SHALL send a POST request to
   * `/auth/refresh` with the stored refresh token before redirecting.
   */

  let mockFetch: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    mockFetch = vi.fn();
    vi.stubGlobal('fetch', mockFetch);
    clearTokens();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('when a 401 is received and refresh token exists, apiFetch POSTs to /auth/refresh with the refresh token', async () => {
    // Arbitrary for API path segments (no leading slash, we add it)
    const pathSegmentArb = fc
      .array(fc.stringMatching(/^[a-z][a-z0-9-]{0,10}$/), { minLength: 1, maxLength: 3 })
      .map((segments) => '/' + segments.join('/'));

    const refreshTokenArb = fc.string({ minLength: 1, maxLength: 50 });

    await fc.assert(
      fc.asyncProperty(pathSegmentArb, refreshTokenArb, async (path, storedRefresh) => {
        mockFetch.mockReset();

        // Set up tokens
        setToken('expired-access-token');
        setRefreshToken(storedRefresh);

        // First call: return 401
        mockFetch.mockResolvedValueOnce(
          new Response(JSON.stringify({ message: 'Unauthorized' }), { status: 401 }),
        );

        // Second call (refresh): return failure to avoid retry complexity
        mockFetch.mockResolvedValueOnce(
          new Response(JSON.stringify({ message: 'Refresh failed' }), { status: 401 }),
        );

        await apiFetch(path);

        // Verify that a refresh attempt was made
        expect(mockFetch).toHaveBeenCalledTimes(2);
        const refreshCall = mockFetch.mock.calls[1];
        expect(refreshCall[0]).toContain('/auth/refresh');
        expect(refreshCall[1].method).toBe('POST');

        const body = JSON.parse(refreshCall[1].body);
        expect(body.refreshToken).toBe(storedRefresh);
      }),
      { numRuns: 100 },
    );
  });
});

describe('Property 5: Retry with new token after successful refresh', () => {
  /**
   * Validates: Requirements 4.2
   *
   * For any API request that initially receives a 401 and then successfully refreshes
   * the token, apiFetch SHALL retry the original request with the new access token
   * in the Authorization header.
   */

  let mockFetch: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    mockFetch = vi.fn();
    vi.stubGlobal('fetch', mockFetch);
    clearTokens();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('after successful refresh, the original request is retried with the new access token', async () => {
    const pathSegmentArb = fc
      .array(fc.stringMatching(/^[a-z][a-z0-9-]{0,10}$/), { minLength: 1, maxLength: 3 })
      .map((segments) => '/' + segments.join('/'));

    // Use alphanumeric tokens to avoid HTTP header whitespace trimming issues
    const newAccessTokenArb = fc.stringMatching(/^[A-Za-z0-9._-]{1,50}$/);
    const newRefreshTokenArb = fc.stringMatching(/^[A-Za-z0-9._-]{1,50}$/);

    await fc.assert(
      fc.asyncProperty(
        pathSegmentArb,
        newAccessTokenArb,
        newRefreshTokenArb,
        async (path, newAccessToken, newRefreshToken) => {
          mockFetch.mockReset();

          // Set up initial tokens
          setToken('expired-token');
          setRefreshToken('valid-refresh-token');

          // First call: return 401
          mockFetch.mockResolvedValueOnce(
            new Response(JSON.stringify({ message: 'Unauthorized' }), { status: 401 }),
          );

          // Second call (refresh): return new tokens
          mockFetch.mockResolvedValueOnce(
            new Response(
              JSON.stringify({
                accessToken: newAccessToken,
                refreshToken: newRefreshToken,
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            ),
          );

          // Third call (retry): return success
          mockFetch.mockResolvedValueOnce(
            new Response(JSON.stringify({ data: 'ok' }), { status: 200 }),
          );

          await apiFetch(path);

          // Verify the retry (3rd call) uses the new access token
          expect(mockFetch).toHaveBeenCalledTimes(3);
          const retryCall = mockFetch.mock.calls[2];
          const retryHeaders = retryCall[1]?.headers;

          // The headers could be a Headers object
          if (retryHeaders instanceof Headers) {
            expect(retryHeaders.get('Authorization')).toBe(`Bearer ${newAccessToken}`);
          } else {
            // Shouldn't happen with our implementation, but handle gracefully
            expect(retryHeaders?.Authorization || retryHeaders?.authorization).toContain(
              newAccessToken,
            );
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});

describe('Property 6: Token clear on refresh failure', () => {
  /**
   * Validates: Requirements 4.3
   *
   * For any set of stored access and refresh tokens, when the refresh endpoint
   * returns an error, apiFetch SHALL clear all tokens from storage leaving
   * getToken() and getRefreshToken() returning null.
   */

  let mockFetch: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    mockFetch = vi.fn();
    vi.stubGlobal('fetch', mockFetch);
    clearTokens();
    // Mock window.location to prevent actual navigation
    Object.defineProperty(window, 'location', {
      value: { href: '', pathname: '/test' },
      writable: true,
      configurable: true,
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('when refresh fails, all tokens are cleared from storage', async () => {
    const accessTokenArb = fc.string({ minLength: 1, maxLength: 50 });
    const refreshTokenArb = fc.string({ minLength: 1, maxLength: 50 });
    const errorStatusArb = fc.integer({ min: 400, max: 599 });

    await fc.assert(
      fc.asyncProperty(
        accessTokenArb,
        refreshTokenArb,
        errorStatusArb,
        async (accessToken, storedRefresh, errorStatus) => {
          mockFetch.mockReset();

          // Set up tokens
          setToken(accessToken);
          setRefreshToken(storedRefresh);

          // Verify tokens are stored before the call
          expect(getToken()).toBe(accessToken);
          expect(getRefreshToken()).toBe(storedRefresh);

          // First call: return 401
          mockFetch.mockResolvedValueOnce(
            new Response(JSON.stringify({ message: 'Unauthorized' }), { status: 401 }),
          );

          // Second call (refresh): return error
          mockFetch.mockResolvedValueOnce(
            new Response(JSON.stringify({ message: 'Refresh failed' }), { status: errorStatus }),
          );

          await apiFetch('/some-endpoint');

          // After refresh failure, all tokens should be cleared
          expect(getToken()).toBeNull();
          expect(getRefreshToken()).toBeNull();
        },
      ),
      { numRuns: 100 },
    );
  });
});

describe('Property 20: Logout clears all tokens', () => {
  /**
   * Validates: Requirements 14.5
   *
   * For any combination of stored access token and refresh token (both non-null),
   * calling logout (clearTokens) SHALL result in getToken() returning null,
   * getRefreshToken() returning null.
   */

  beforeEach(() => {
    clearTokens();
  });

  it('clearTokens clears both access and refresh tokens for any stored values', () => {
    fc.assert(
      fc.property(
        fc.string({ minLength: 1 }),
        fc.string({ minLength: 1 }),
        (accessToken, refreshTokenValue) => {
          // Store both tokens
          setToken(accessToken);
          setRefreshToken(refreshTokenValue);

          // Verify they are stored
          expect(getToken()).toBe(accessToken);
          expect(getRefreshToken()).toBe(refreshTokenValue);

          // Call clearTokens (logout)
          clearTokens();

          // Both should be null
          expect(getToken()).toBeNull();
          expect(getRefreshToken()).toBeNull();
        },
      ),
      { numRuns: 100 },
    );
  });
});
