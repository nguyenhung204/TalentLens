import type { SessionUser } from '@/features/auth/types';
import { getApiBaseUrl } from './api-url';

export { getApiBaseUrl };

/**
 * Auth tokens live in httpOnly cookies set by the API, so this module never
 * reads, writes or stores them. The browser attaches them automatically as long
 * as every request opts into credentials.
 */
const CREDENTIALS: RequestCredentials = 'include';

/** Endpoints where a 401 is the real answer, not an expired-session signal. */
const NO_RETRY_PATHS = new Set([
  '/auth/login',
  '/auth/register',
  '/auth/refresh',
  '/auth/logout',
  '/auth/forgot-password',
  '/auth/reset-password',
  '/auth/me',
]);

/** A transport-level error with the HTTP status retained for callers that need it. */
export class ApiRequestError extends Error {
  constructor(
    message: string,
    public readonly status: number,
  ) {
    super(message);
    this.name = 'ApiRequestError';
  }
}

/** In-flight refresh, shared so parallel 401s trigger only one rotation. */
let refreshInFlight: Promise<SessionUser | null> | null = null;

function request(path: string, options?: RequestInit): Promise<Response> {
  return fetch(`${getApiBaseUrl()}${path}`, { ...options, credentials: CREDENTIALS });
}

async function readUser(response: Response): Promise<SessionUser | null> {
  if (!response.ok) {
    return null;
  }
  try {
    const body = await response.json();
    return (body?.user as SessionUser) ?? null;
  } catch {
    return null;
  }
}

/**
 * Rotates the session using the refresh cookie. Concurrent callers await the
 * same request, otherwise the second one would replay an already-rotated token.
 */
export function refreshSession(): Promise<SessionUser | null> {
  refreshInFlight ??= request('/auth/refresh', { method: 'POST' })
    .then(readUser)
    .catch(() => null)
    .finally(() => {
      refreshInFlight = null;
    });
  return refreshInFlight;
}

/**
 * Reads the current session from the access cookie, rotating once if it has
 * expired. Returns null when signed out — it never redirects, so callers on
 * public pages can check for a session without being bounced to /login.
 */
export async function fetchSession(): Promise<SessionUser | null> {
  const response = await request('/auth/me');
  if (response.status !== 401) {
    return readUser(response);
  }
  if (!(await refreshSession())) {
    return null;
  }
  return readUser(await request('/auth/me'));
}

/** Revokes the refresh token server-side and clears both cookies. */
export async function endSession(): Promise<void> {
  try {
    await request('/auth/logout', { method: 'POST' });
  } catch {
    // Signing out locally must succeed even if the network call does not.
  }
}

export function redirectToLogin(): void {
  if (typeof window === 'undefined') {
    return;
  }
  sessionStorage.setItem('redirect_after_login', window.location.pathname);
  window.location.href = '/login';
}

/**
 * Fetch wrapper that sends the auth cookies and recovers from an expired
 * access token by rotating the refresh cookie once, then replaying the request.
 * A failed rotation means the session is gone, so the user is sent to /login.
 */
export async function apiFetch(
  path: string,
  options?: RequestInit,
): Promise<Response> {
  const response = await request(path, options);

  if (response.status !== 401 || NO_RETRY_PATHS.has(path)) {
    return response;
  }

  if (!(await refreshSession())) {
    redirectToLogin();
    return response;
  }

  return request(path, options);
}

function messageFromErrorPayload(payload: unknown): string | null {
  if (!payload || typeof payload !== 'object' || !('message' in payload)) {
    return null;
  }
  const message = (payload as { message?: unknown }).message;
  if (Array.isArray(message)) {
    return message.filter((item): item is string => typeof item === 'string').join(', ') || null;
  }
  return typeof message === 'string' && message.trim() ? message : null;
}

/**
 * Execute an authenticated request and turn non-2xx responses into one typed
 * error. Feature API modules should use this boundary instead of repeating
 * response parsing and error handling in pages and hooks.
 */
export async function apiRequest(
  path: string,
  options?: RequestInit,
  fallbackMessage = 'Request failed',
): Promise<Response> {
  const response = await apiFetch(path, options);
  if (response.ok) return response;

  const payload = await response.json().catch(() => null);
  const message = messageFromErrorPayload(payload);
  throw new ApiRequestError(
    message ?? `${fallbackMessage} (${response.status})`,
    response.status,
  );
}

/** Execute an authenticated JSON request. Use apiRequest for empty responses. */
export async function apiJson<T>(
  path: string,
  options?: RequestInit,
  fallbackMessage?: string,
): Promise<T> {
  const response = await apiRequest(path, options, fallbackMessage);
  if (response.status === 204) return undefined as T;
  return response.json() as Promise<T>;
}
