import type { SessionUser } from '@/features/auth/types';
import { getApiBaseUrl } from './api-url';
import { getStoredLocale, translate } from './i18n';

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

type SessionListener = (user: SessionUser) => void;
const sessionListeners = new Set<SessionListener>();

/**
 * Called with the user of every successful silent refresh (e.g. new roles
 * after an admin changed them), so the auth store can follow without this
 * module importing it. Returns the unsubscribe function.
 */
export function onSessionRefreshed(listener: SessionListener): () => void {
  sessionListeners.add(listener);
  return () => sessionListeners.delete(listener);
}

/** sessionStorage key read by the login page to explain why it was opened. */
export const LOGIN_NOTICE_KEY = 'login_notice';
/** The access token was revoked server-side (account locked) and refresh failed. */
export const LOGIN_NOTICE_REVOKED = 'session_revoked';
/** The refresh itself was refused because the account is locked. */
export const LOGIN_NOTICE_DISABLED = 'account_disabled';

/** Why the last `/auth/refresh` was refused, when the gateway said so. Reset on every rotation. */
let lastRefreshFailure: typeof LOGIN_NOTICE_DISABLED | null = null;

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

/** Web Lock name that serialises refresh across every tab of this origin. */
const REFRESH_LOCK = 'talentlens-auth-refresh';

/**
 * Upper bound for one refresh while the cross-tab lock is held. A hung request
 * would otherwise keep the lock forever and stall every tab's 401 recovery;
 * aborting maps to "no session" (same as any failed rotation).
 */
const REFRESH_TIMEOUT_MS = 15_000;

async function rotate(): Promise<SessionUser | null> {
  lastRefreshFailure = null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REFRESH_TIMEOUT_MS);
  try {
    const response = await request('/auth/refresh', {
      method: 'POST',
      signal: controller.signal,
    });
    if (response.status === 401 && (await hasMessage(response, 'Account disabled'))) {
      lastRefreshFailure = LOGIN_NOTICE_DISABLED;
    }
    return await readUser(response);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The server revokes the whole session family when a rotated refresh token is
 * replayed, so two tabs must never present the same token. Holding a Web Lock
 * for the duration of the request does that: the refresh cookie is shared by
 * all tabs and the browser stores the rotated one before `fetch` resolves, so
 * a tab that waited on the lock sends the NEW token and simply rotates again.
 * That costs one request per waiting tab; probing `/auth/me` first would save
 * a rotation only in the multi-tab case and cost an extra request in the usual
 * single-tab case. Browsers without Web Locks fall back to the unguarded call.
 */
async function rotateAcrossTabs(): Promise<SessionUser | null> {
  const locks = typeof navigator === 'undefined' ? undefined : navigator.locks;
  if (!locks) {
    return rotate();
  }
  // lib.dom types request() as Promise<callback's return>; await unwraps it.
  const user: SessionUser | null = await locks.request(REFRESH_LOCK, rotate);
  return user;
}

/**
 * Rotates the session using the refresh cookie. Concurrent callers in this tab
 * await the same request; other tabs queue behind the cross-tab lock.
 */
export function refreshSession(): Promise<SessionUser | null> {
  refreshInFlight ??= rotateAcrossTabs()
    .then((user) => {
      if (user) {
        // One failing listener must not turn a good refresh into a signed-out session.
        for (const listener of sessionListeners) {
          try {
            listener(user);
          } catch (error) {
            console.warn('session listener failed', error);
          }
        }
      }
      return user;
    })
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

export function redirectToLogin(notice?: string): void {
  if (typeof window === 'undefined') {
    return;
  }
  sessionStorage.setItem('redirect_after_login', window.location.pathname);
  if (notice) sessionStorage.setItem(LOGIN_NOTICE_KEY, notice);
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
    redirectToLogin(
      (await hasMessage(response, 'Session revoked'))
        ? LOGIN_NOTICE_REVOKED
        : lastRefreshFailure === LOGIN_NOTICE_DISABLED
          ? LOGIN_NOTICE_DISABLED
          : undefined,
    );
    return response;
  }

  return request(path, options);
}

/** True when the JSON body of `response` carries exactly this `message` (the response stays readable). */
async function hasMessage(response: Response, message: string): Promise<boolean> {
  try {
    const body = (await response.clone().json()) as { message?: unknown } | null;
    return body?.message === message;
  } catch {
    return false;
  }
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
  // The gateway answers a throttled request with code RATE_LIMITED: show a
  // localized hint instead of the raw English status text.
  if (response.status === 429) {
    throw new ApiRequestError(translate(getStoredLocale(), 'api.rateLimited'), 429);
  }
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
