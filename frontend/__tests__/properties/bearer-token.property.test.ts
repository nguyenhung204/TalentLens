import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fc from 'fast-check';
import { setToken, apiFetch } from '@/lib/api-client';

/**
 * Property 11: REST requests include Bearer token
 *
 * Validates: Requirements 10.2
 *
 * For any REST API request made by the frontend, the request headers SHALL include
 * an `Authorization` header with the value `Bearer {token}` where `{token}` is the
 * current JWT token.
 */
describe('Property 11: REST requests include Bearer token', () => {
  let mockFetch: ReturnType<typeof vi.fn>;

  // Generate token strings that resemble real JWT tokens (non-empty, no leading/trailing whitespace).
  // The Headers API normalizes whitespace in header values, so we constrain to tokens
  // that don't have leading/trailing whitespace (matching real-world JWT behavior).
  const tokenArb = fc.string({ minLength: 1 }).filter((s) => s.trim().length > 0 && s === s.trim());

  beforeEach(() => {
    mockFetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({}), { status: 200 })
    );
    vi.stubGlobal('fetch', mockFetch);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('for any non-empty token, apiFetch includes Authorization: Bearer {token} header', async () => {
    /**
     * Validates: Requirements 10.2
     */
    await fc.assert(
      fc.asyncProperty(tokenArb, async (token) => {
        mockFetch.mockClear();
        mockFetch.mockResolvedValue(
          new Response(JSON.stringify({}), { status: 200 })
        );

        setToken(token);
        await apiFetch('/test-endpoint');

        expect(mockFetch).toHaveBeenCalledTimes(1);

        const [, options] = mockFetch.mock.calls[0];
        const headers = options.headers as Headers;
        const authHeader = headers.get('Authorization');

        expect(authHeader).toBe(`Bearer ${token}`);
      }),
      { numRuns: 100 }
    );
  });

  it('the token value in the header matches exactly what was set via setToken', async () => {
    /**
     * Validates: Requirements 10.2
     */
    await fc.assert(
      fc.asyncProperty(tokenArb, async (token) => {
        mockFetch.mockClear();
        mockFetch.mockResolvedValue(
          new Response(JSON.stringify({}), { status: 200 })
        );

        setToken(token);
        await apiFetch('/another-endpoint');

        const [, options] = mockFetch.mock.calls[0];
        const headers = options.headers as Headers;
        const authHeader = headers.get('Authorization');

        // Extract the token portion after "Bearer "
        const extractedToken = authHeader!.substring('Bearer '.length);
        expect(extractedToken).toBe(token);
      }),
      { numRuns: 100 }
    );
  });

  it('the header format is exactly "Bearer " + token (single space separator)', async () => {
    /**
     * Validates: Requirements 10.2
     */
    await fc.assert(
      fc.asyncProperty(tokenArb, async (token) => {
        mockFetch.mockClear();
        mockFetch.mockResolvedValue(
          new Response(JSON.stringify({}), { status: 200 })
        );

        setToken(token);
        await apiFetch('/format-check');

        const [, options] = mockFetch.mock.calls[0];
        const headers = options.headers as Headers;
        const authHeader = headers.get('Authorization');

        // Verify exact format: "Bearer " (with single space) followed by token
        expect(authHeader).toBe('Bearer ' + token);
      }),
      { numRuns: 100 }
    );
  });
});
