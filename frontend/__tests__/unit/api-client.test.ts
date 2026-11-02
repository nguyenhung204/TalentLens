import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import {
  apiFetch,
  endSession,
  fetchSession,
  redirectToLogin,
  refreshSession,
  apiRequest,
  ApiRequestError,
} from '@/lib/api-client';

const USER = { id: 'u1', email: 'a@b.co', roles: ['candidate'] };

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status });
}

describe('api-client (cookie-based auth)', () => {
  const mockFetch = vi.fn();

  beforeEach(() => {
    mockFetch.mockReset();
    vi.stubGlobal('fetch', mockFetch);
    sessionStorage.clear();
    localStorage.clear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  describe('token confidentiality', () => {
    it('exposes no token getters or setters', async () => {
      const client = await import('@/lib/api-client');

      expect(client).not.toHaveProperty('getToken');
      expect(client).not.toHaveProperty('setToken');
      expect(client).not.toHaveProperty('getRefreshToken');
      expect(client).not.toHaveProperty('setRefreshToken');
      expect(client).not.toHaveProperty('clearTokens');
    });

    it('sends no Authorization header — the cookie carries the token', async () => {
      mockFetch.mockResolvedValue(jsonResponse({}));

      await apiFetch('/test');

      const init = mockFetch.mock.calls[0][1] as RequestInit;
      const headers = new Headers(init.headers);
      expect(headers.get('Authorization')).toBeNull();
    });

    it('writes nothing to localStorage or sessionStorage on a normal call', async () => {
      mockFetch.mockResolvedValue(jsonResponse({}));

      await apiFetch('/test');

      expect(localStorage.length).toBe(0);
      expect(sessionStorage.length).toBe(0);
    });

    it('stores no token when a session is established', async () => {
      mockFetch.mockResolvedValue(jsonResponse({ user: USER }));

      await refreshSession();

      expect(localStorage.length).toBe(0);
      expect(sessionStorage.length).toBe(0);
    });
  });

  describe('apiFetch', () => {
    it('sends credentials so the browser attaches the auth cookies', async () => {
      mockFetch.mockResolvedValue(jsonResponse({}));

      await apiFetch('/test');

      expect(mockFetch).toHaveBeenCalledWith(
        'http://localhost:3001/test',
        expect.objectContaining({ credentials: 'include' }),
      );
    });

    it('preserves method, body and custom headers', async () => {
      mockFetch.mockResolvedValue(jsonResponse({}));

      await apiFetch('/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{"a":1}',
      });

      const init = mockFetch.mock.calls[0][1] as RequestInit;
      expect(init.method).toBe('POST');
      expect(init.body).toBe('{"a":1}');
      expect(new Headers(init.headers).get('Content-Type')).toBe(
        'application/json',
      );
    });

    it('passes non-401 responses straight through', async () => {
      mockFetch.mockResolvedValue(jsonResponse({ error: 'nope' }, 403));

      const response = await apiFetch('/protected');

      expect(response.status).toBe(403);
      expect(mockFetch).toHaveBeenCalledTimes(1);
    });

    it('refreshes then retries once on 401', async () => {
      mockFetch
        .mockResolvedValueOnce(new Response('', { status: 401 }))
        .mockResolvedValueOnce(jsonResponse({ user: USER }))
        .mockResolvedValueOnce(jsonResponse({ data: 'ok' }));

      const result = await apiFetch('/protected');

      expect(result.status).toBe(200);
      expect(mockFetch).toHaveBeenCalledTimes(3);
      expect(mockFetch.mock.calls[1][0]).toBe(
        'http://localhost:3001/auth/refresh',
      );
      expect(mockFetch.mock.calls[2][0]).toBe(
        'http://localhost:3001/protected',
      );
    });

    it('sends no refresh token in the refresh body — the cookie carries it', async () => {
      mockFetch
        .mockResolvedValueOnce(new Response('', { status: 401 }))
        .mockResolvedValueOnce(jsonResponse({ user: USER }))
        .mockResolvedValueOnce(jsonResponse({}));

      await apiFetch('/protected');

      const refreshInit = mockFetch.mock.calls[1][1] as RequestInit;
      expect(refreshInit.method).toBe('POST');
      expect(refreshInit.body).toBeUndefined();
      expect(refreshInit.credentials).toBe('include');
    });

    it('replays the original method and body after refreshing', async () => {
      mockFetch
        .mockResolvedValueOnce(new Response('', { status: 401 }))
        .mockResolvedValueOnce(jsonResponse({ user: USER }))
        .mockResolvedValueOnce(jsonResponse({}));

      await apiFetch('/protected', { method: 'PUT', body: '{"x":1}' });

      const retryInit = mockFetch.mock.calls[2][1] as RequestInit;
      expect(retryInit.method).toBe('PUT');
      expect(retryInit.body).toBe('{"x":1}');
    });

    it('redirects to /login when the refresh is rejected', async () => {
      const locationMock = { href: '', pathname: '/some-page' };
      vi.stubGlobal('window', {
        location: locationMock,
        sessionStorage: globalThis.sessionStorage,
      });
      mockFetch
        .mockResolvedValueOnce(new Response('', { status: 401 }))
        .mockResolvedValueOnce(new Response('', { status: 401 }));

      const response = await apiFetch('/protected');

      expect(response.status).toBe(401);
      expect(locationMock.href).toBe('/login');
      expect(sessionStorage.getItem('redirect_after_login')).toBe('/some-page');
      expect(mockFetch).toHaveBeenCalledTimes(2);
    });

    it.each([
      '/auth/login',
      '/auth/register',
      '/auth/refresh',
      '/auth/logout',
      '/auth/forgot-password',
      '/auth/me',
    ])('never tries to refresh after a 401 from %s', async (path) => {
      mockFetch.mockResolvedValue(new Response('', { status: 401 }));

      const response = await apiFetch(path);

      expect(response.status).toBe(401);
      expect(mockFetch).toHaveBeenCalledTimes(1);
    });

    it('issues a single refresh for parallel 401s', async () => {
      mockFetch.mockImplementation((url: string) => {
        if (url.endsWith('/auth/refresh')) {
          return Promise.resolve(jsonResponse({ user: USER }));
        }
        return Promise.resolve(
          mockFetch.mock.calls.filter((c) => c[0].endsWith('/a')).length > 1 ||
            mockFetch.mock.calls.filter((c) => c[0].endsWith('/b')).length > 1
            ? jsonResponse({})
            : new Response('', { status: 401 }),
        );
      });

      await Promise.all([apiFetch('/a'), apiFetch('/b')]);

      const refreshCalls = mockFetch.mock.calls.filter((c) =>
        String(c[0]).endsWith('/auth/refresh'),
      );
      expect(refreshCalls).toHaveLength(1);
    });
  });

  describe('refreshSession', () => {
    it('returns the rotated user on success', async () => {
      mockFetch.mockResolvedValue(jsonResponse({ user: USER }));

      await expect(refreshSession()).resolves.toEqual(USER);
    });

    it('returns null when the refresh cookie is missing or dead', async () => {
      mockFetch.mockResolvedValue(new Response('', { status: 401 }));

      await expect(refreshSession()).resolves.toBeNull();
    });

    it('returns null instead of throwing when the network fails', async () => {
      mockFetch.mockRejectedValue(new Error('offline'));

      await expect(refreshSession()).resolves.toBeNull();
    });

    it('allows a new refresh after the previous one settles', async () => {
      mockFetch.mockResolvedValue(jsonResponse({ user: USER }));

      await refreshSession();
      await refreshSession();

      expect(mockFetch).toHaveBeenCalledTimes(2);
    });
  });

  describe('fetchSession', () => {
    it('returns the user from /auth/me', async () => {
      mockFetch.mockResolvedValue(jsonResponse({ user: USER }));

      await expect(fetchSession()).resolves.toEqual(USER);
      expect(mockFetch.mock.calls[0][0]).toBe('http://localhost:3001/auth/me');
    });

    it('rotates once when the access cookie has expired', async () => {
      mockFetch
        .mockResolvedValueOnce(new Response('', { status: 401 }))
        .mockResolvedValueOnce(jsonResponse({ user: USER }))
        .mockResolvedValueOnce(jsonResponse({ user: USER }));

      await expect(fetchSession()).resolves.toEqual(USER);
      expect(mockFetch.mock.calls[1][0]).toBe(
        'http://localhost:3001/auth/refresh',
      );
    });

    it('returns null for a guest without redirecting', async () => {
      const locationMock = { href: '', pathname: '/login' };
      vi.stubGlobal('window', {
        location: locationMock,
        sessionStorage: globalThis.sessionStorage,
      });
      mockFetch.mockResolvedValue(new Response('', { status: 401 }));

      await expect(fetchSession()).resolves.toBeNull();
      expect(locationMock.href).toBe('');
    });
  });

  describe('endSession', () => {
    it('posts to /auth/logout with credentials so the server can clear cookies', async () => {
      mockFetch.mockResolvedValue(new Response(null, { status: 204 }));

      await endSession();

      expect(mockFetch).toHaveBeenCalledWith(
        'http://localhost:3001/auth/logout',
        expect.objectContaining({ method: 'POST', credentials: 'include' }),
      );
    });

    it('resolves even when the request fails, so sign-out never blocks', async () => {
      mockFetch.mockRejectedValue(new Error('offline'));

      await expect(endSession()).resolves.toBeUndefined();
    });
  });

  describe('redirectToLogin', () => {
    it('remembers the current path for post-login return', () => {
      const locationMock = { href: '', pathname: '/campaigns/42' };
      vi.stubGlobal('window', {
        location: locationMock,
        sessionStorage: globalThis.sessionStorage,
      });

      redirectToLogin();

      expect(sessionStorage.getItem('redirect_after_login')).toBe(
        '/campaigns/42',
      );
      expect(locationMock.href).toBe('/login');
    });
  });

  describe('rate limiting (429)', () => {
    it('turns a throttled response into a localized ApiRequestError', async () => {
      localStorage.setItem('locale', 'vi');
      mockFetch.mockResolvedValue(
        jsonResponse({ statusCode: 429, code: 'RATE_LIMITED', message: 'Too Many Requests' }, 429),
      );

      const err = await apiRequest('/cv/upload-url').catch((e) => e);

      expect(err).toBeInstanceOf(ApiRequestError);
      expect(err.status).toBe(429);
      expect(err.message).toBe('Bạn thao tác quá nhanh. Vui lòng đợi một lát rồi thử lại.');
    });
  });
});
