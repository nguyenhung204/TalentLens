import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import { apiFetch, setToken, getToken, setRefreshToken, getRefreshToken, clearTokens, createSession, getJobDescriptions, getSessionResults } from '@/lib/api-client';

describe('api-client', () => {
  const mockFetch = vi.fn();

  beforeEach(() => {
    mockFetch.mockReset();
    vi.stubGlobal('fetch', mockFetch);
    clearTokens();
    setToken('test-jwt-token');
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  describe('getToken / setToken', () => {
    it('stores and retrieves token', () => {
      setToken('my-token');
      expect(getToken()).toBe('my-token');
    });
  });

  describe('getRefreshToken / setRefreshToken', () => {
    it('stores and retrieves refresh token', () => {
      setRefreshToken('my-refresh-token');
      expect(getRefreshToken()).toBe('my-refresh-token');
    });
  });

  describe('clearTokens', () => {
    it('clears both access and refresh tokens', () => {
      setToken('access');
      setRefreshToken('refresh');
      clearTokens();
      expect(getToken()).toBeNull();
      expect(getRefreshToken()).toBeNull();
    });
  });

  describe('apiFetch', () => {
    it('injects Authorization Bearer header', async () => {
      mockFetch.mockResolvedValue(new Response('{}', { status: 200 }));

      await apiFetch('/test');

      expect(mockFetch).toHaveBeenCalledWith(
        'http://localhost:3000/test',
        expect.objectContaining({
          headers: expect.any(Headers),
        }),
      );

      const calledHeaders = mockFetch.mock.calls[0][1].headers as Headers;
      expect(calledHeaders.get('Authorization')).toBe('Bearer test-jwt-token');
    });

    it('returns 401 response when no refresh token is stored', async () => {
      mockFetch.mockResolvedValue(new Response('', { status: 401 }));

      const response = await apiFetch('/protected');

      expect(response.status).toBe(401);
    });

    it('attempts refresh and retries on 401 when refresh token is stored', async () => {
      setRefreshToken('my-refresh-token');
      const refreshResponse = new Response(
        JSON.stringify({ accessToken: 'new-access', refreshToken: 'new-refresh' }),
        { status: 200 },
      );
      const retryResponse = new Response('{"data":"ok"}', { status: 200 });
      mockFetch
        .mockResolvedValueOnce(new Response('', { status: 401 })) // original request
        .mockResolvedValueOnce(refreshResponse) // refresh call
        .mockResolvedValueOnce(retryResponse); // retried request

      const result = await apiFetch('/protected');

      expect(result.status).toBe(200);
      // Verify refresh was called
      expect(mockFetch.mock.calls[1][0]).toBe('http://localhost:3000/auth/refresh');
      const refreshBody = JSON.parse(mockFetch.mock.calls[1][1].body);
      expect(refreshBody.refreshToken).toBe('my-refresh-token');
      // Verify retry was called with new token
      const retryHeaders = mockFetch.mock.calls[2][1].headers as Headers;
      expect(retryHeaders.get('Authorization')).toBe('Bearer new-access');
    });

    it('clears tokens and redirects on refresh failure', async () => {
      setRefreshToken('expired-refresh-token');
      const locationMock = { href: '', pathname: '/some-page' };
      vi.stubGlobal('window', { location: locationMock, sessionStorage: globalThis.sessionStorage });
      mockFetch
        .mockResolvedValueOnce(new Response('', { status: 401 })) // original request
        .mockResolvedValueOnce(new Response('', { status: 401 })); // refresh fails

      await apiFetch('/protected');

      expect(getToken()).toBeNull();
      expect(getRefreshToken()).toBeNull();
      expect(locationMock.href).toBe('/login');
    });

    it('does not attempt refresh for the refresh endpoint itself', async () => {
      setRefreshToken('my-refresh-token');
      mockFetch.mockResolvedValue(new Response('', { status: 401 }));

      const response = await apiFetch('/auth/refresh');

      expect(response.status).toBe(401);
      // Should only call fetch once (no recursive refresh attempt)
      expect(mockFetch).toHaveBeenCalledTimes(1);
    });

    it('merges custom headers with auth header', async () => {
      mockFetch.mockResolvedValue(new Response('{}', { status: 200 }));

      await apiFetch('/test', {
        headers: { 'Content-Type': 'application/json' },
      });

      const calledHeaders = mockFetch.mock.calls[0][1].headers as Headers;
      expect(calledHeaders.get('Authorization')).toBe('Bearer test-jwt-token');
      expect(calledHeaders.get('Content-Type')).toBe('application/json');
    });
  });

  describe('createSession', () => {
    it('sends POST with correct payload and returns response', async () => {
      const mockResponse = {
        id: 'session-123',
        user_id: 'user-1',
        job_description_id: 'jd-1',
        cv_document_id: null,
        status: 'created',
        started_at: null,
        completed_at: null,
        duration_seconds: null,
        overall_score: null,
        summary: null,
        created_at: '2024-01-01T00:00:00Z',
      };
      mockFetch.mockResolvedValue(new Response(JSON.stringify(mockResponse), { status: 201 }));

      const result = await createSession({ job_description_id: 'jd-1', language_preference: 'en' });

      expect(result).toEqual(mockResponse);
      const [url, options] = mockFetch.mock.calls[0];
      expect(url).toBe('http://localhost:3000/interviews/sessions');
      expect(options.method).toBe('POST');
      expect(JSON.parse(options.body)).toEqual({ job_description_id: 'jd-1', language_preference: 'en' });
    });

    it('throws error on non-ok response', async () => {
      mockFetch.mockResolvedValue(
        new Response(JSON.stringify({ message: 'Invalid JD' }), { status: 400 }),
      );

      await expect(createSession({ job_description_id: 'bad', language_preference: 'en' })).rejects.toThrow('Invalid JD');
    });
  });

  describe('getJobDescriptions', () => {
    it('fetches and returns job descriptions', async () => {
      const mockJDs = [
        { id: '1', title: 'Engineer', company: 'Acme', description: 'Build things' },
      ];
      mockFetch.mockResolvedValue(new Response(JSON.stringify(mockJDs), { status: 200 }));

      const result = await getJobDescriptions();

      expect(result).toEqual(mockJDs);
      expect(mockFetch.mock.calls[0][0]).toBe('http://localhost:3000/job-descriptions');
    });
  });

  describe('getSessionResults', () => {
    it('fetches results for a given session ID', async () => {
      const mockResults = {
        sessionId: 'sess-1',
        overallScore: 7.5,
        durationSeconds: 1200,
        scores: [],
        summary: {},
      };
      mockFetch.mockResolvedValue(new Response(JSON.stringify(mockResults), { status: 200 }));

      const result = await getSessionResults('sess-1');

      expect(result).toEqual(mockResults);
      expect(mockFetch.mock.calls[0][0]).toBe(
        'http://localhost:3000/interviews/sessions/sess-1/results',
      );
    });
  });
});
