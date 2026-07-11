import type { CreateSessionRequest, CreateSessionResponse, JobDescription } from '@/types/api';
import type { SessionResults } from '@/types/results';

const BASE_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3000';

// Module-level token storage
let token: string | null = null;
let refreshToken: string | null = null;

export function getToken(): string | null {
  if (token) return token;
  // Fallback: read from sessionStorage (persists across page navigation)
  if (typeof window !== 'undefined') {
    const stored = sessionStorage.getItem('auth_token');
    if (stored) {
      token = stored;
      return stored;
    }
  }
  return null;
}

export function setToken(newToken: string): void {
  token = newToken;
  if (typeof window !== 'undefined') {
    sessionStorage.setItem('auth_token', newToken);
  }
}

export function getRefreshToken(): string | null {
  if (refreshToken) return refreshToken;
  if (typeof window !== 'undefined') {
    const stored = localStorage.getItem('refresh_token');
    if (stored) {
      refreshToken = stored;
      return stored;
    }
  }
  return null;
}

export function setRefreshToken(newToken: string): void {
  refreshToken = newToken;
  if (typeof window !== 'undefined') {
    localStorage.setItem('refresh_token', newToken);
  }
}

export function clearTokens(): void {
  token = null;
  refreshToken = null;
  if (typeof window !== 'undefined') {
    sessionStorage.removeItem('auth_token');
    localStorage.removeItem('refresh_token');
  }
}

/**
 * Build headers from options, injecting the Authorization header with the current access token.
 */
function buildHeaders(options?: RequestInit): Headers {
  const headers = new Headers();

  if (options?.headers) {
    const incoming = options.headers;
    if (incoming instanceof Headers) {
      incoming.forEach((value, key) => headers.set(key, value));
    } else if (Array.isArray(incoming)) {
      incoming.forEach(([key, value]) => headers.set(key, value));
    } else {
      Object.entries(incoming).forEach(([key, value]) => headers.set(key, value));
    }
  }

  const currentToken = getToken();
  if (currentToken) {
    headers.set('Authorization', `Bearer ${currentToken}`);
  }

  return headers;
}

/**
 * Fetch wrapper that injects Authorization header and handles 401 with automatic token refresh.
 *
 * On 401 response:
 * - If a refresh token is stored and the request is NOT to the refresh endpoint,
 *   attempts POST `/auth/refresh` with the stored refresh token.
 * - On successful refresh: updates stored tokens and retries the original request.
 * - On refresh failure: clears all tokens, stores current path for redirect, and redirects to `/login`.
 * - If no refresh token is available, returns the 401 response as-is.
 */
export async function apiFetch(path: string, options?: RequestInit): Promise<Response> {
  const headers = buildHeaders(options);

  const response = await fetch(`${BASE_URL}${path}`, {
    ...options,
    headers,
  });

  if (response.status === 401) {
    // Don't attempt refresh for the refresh endpoint itself (avoid infinite loop)
    if (path === '/auth/refresh') {
      return response;
    }

    const storedRefreshToken = getRefreshToken();

    // If no refresh token is stored, just return the 401 response
    if (!storedRefreshToken) {
      return response;
    }

    // Attempt token refresh
    const refreshResponse = await fetch(`${BASE_URL}/auth/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refreshToken: storedRefreshToken }),
    });

    if (refreshResponse.ok) {
      const data = await refreshResponse.json();
      // Store new tokens
      setToken(data.accessToken);
      setRefreshToken(data.refreshToken);

      // Retry original request with new access token
      const retryHeaders = buildHeaders(options);
      return fetch(`${BASE_URL}${path}`, {
        ...options,
        headers: retryHeaders,
      });
    } else {
      // Refresh failed — clear tokens and redirect to login
      clearTokens();
      if (typeof window !== 'undefined') {
        // Store current path so we can redirect back after login
        sessionStorage.setItem('redirect_after_login', window.location.pathname);
        window.location.href = '/login';
      }
      return response;
    }
  }

  return response;
}

/**
 * POST /interviews/sessions — create a new interview session.
 */
export async function createSession(request: CreateSessionRequest): Promise<CreateSessionResponse> {
  const response = await apiFetch('/interviews/sessions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(request),
  });

  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error(body.message || `Session creation failed (${response.status})`);
  }

  return response.json();
}

/**
 * GET /job-descriptions — fetch available job descriptions.
 */
export async function getJobDescriptions(): Promise<JobDescription[]> {
  const response = await apiFetch('/job-descriptions');

  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error(body.message || `Failed to fetch job descriptions (${response.status})`);
  }

  return response.json();
}

/**
 * GET /interviews/sessions/:sessionId/results — fetch session results.
 */
export async function getSessionResults(sessionId: string): Promise<SessionResults> {
  const response = await apiFetch(`/interviews/sessions/${sessionId}/results`);

  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error(body.message || `Failed to fetch session results (${response.status})`);
  }

  return response.json();
}
