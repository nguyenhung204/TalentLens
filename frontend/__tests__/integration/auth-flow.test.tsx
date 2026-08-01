import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup, act } from '@testing-library/react';
import React from 'react';

/**
 * Integration test: Auth flow end-to-end over httpOnly cookies.
 *
 * Validates:
 * - Login with credentials → session cookies set by the server → protected routes accessible
 * - Token refresh on 401 → original request retried, no token touched by JS
 * - Refresh failure → redirect to /login with nothing left in web storage
 * - Logout → refresh token revoked server-side → redirect to /login
 *
 * Requirements: 1.2-1.4, 4.1-4.3, 14.5
 */

// --- Navigation mocks ---
let mockPathname = '/login';
const mockReplace = vi.fn();
const mockPush = vi.fn();

vi.mock('next/navigation', () => ({
  usePathname: () => mockPathname,
  useRouter: () => ({
    replace: mockReplace,
    push: mockPush,
  }),
}));

vi.mock('next/link', () => ({
  default: ({ children, href, ...props }: { children: React.ReactNode; href: string; [key: string]: unknown }) => (
    <a href={href} {...props}>{children}</a>
  ),
}));

// --- Phosphor icons mock ---
vi.mock('@phosphor-icons/react', () => ({
  SpinnerGap: (props: Record<string, unknown>) => React.createElement('span', { 'data-testid': 'icon-spinner', ...props }),
  House: (props: Record<string, unknown>) => React.createElement('span', { ...props }),
  User: (props: Record<string, unknown>) => React.createElement('span', { ...props }),
  FileArrowUp: (props: Record<string, unknown>) => React.createElement('span', { ...props }),
  Briefcase: (props: Record<string, unknown>) => React.createElement('span', { ...props }),
  Microphone: (props: Record<string, unknown>) => React.createElement('span', { ...props }),
  ChartBar: (props: Record<string, unknown>) => React.createElement('span', { ...props }),
  List: (props: Record<string, unknown>) => React.createElement('span', { ...props }),
  X: (props: Record<string, unknown>) => React.createElement('span', { ...props }),
  SignOut: (props: Record<string, unknown>) => React.createElement('span', { ...props }),
  Globe: (props: Record<string, unknown>) => React.createElement('span', { ...props }),
  CaretLeft: (props: Record<string, unknown>) => React.createElement('span', { ...props }),
  CaretRight: (props: Record<string, unknown>) => React.createElement('span', { ...props }),
}));

// We use the real stores and api-client, but mock fetch
const mockFetch = vi.fn();
(globalThis as unknown as { fetch: typeof fetch }).fetch = mockFetch;

import { I18nProvider } from '@/lib/i18n';
import { apiFetch } from '@/lib/api-client';
import { useAuthStore } from '@/stores/auth-store';
import { AuthGuard } from '@/components/auth-guard';
import LoginPage from '@/app/(public)/login/page';

const USER = {
  id: 'user-1',
  email: 'user@example.com',
  roles: ['candidate'],
};

function renderWithI18n(ui: React.ReactElement) {
  return render(<I18nProvider>{ui}</I18nProvider>);
}

function jsonOk(body: unknown) {
  return { ok: true, status: 200, json: async () => body };
}

function jsonUnauthorized(message = 'Unauthorized') {
  return { ok: false, status: 401, json: async () => ({ message }) };
}

/** Replaces window.location and reports what href was assigned. */
function stubLocation(pathname: string) {
  const hrefSetter = vi.fn();
  Object.defineProperty(window, 'location', {
    value: { pathname, href: `http://localhost${pathname}` },
    writable: true,
    configurable: true,
  });
  Object.defineProperty(window.location, 'href', {
    set: hrefSetter,
    get: () => `http://localhost${pathname}`,
    configurable: true,
  });
  return hrefSetter;
}

function fillAndSubmitLogin() {
  fireEvent.change(screen.getByLabelText(/email/i), {
    target: { value: 'user@example.com' },
  });
  fireEvent.change(screen.getByLabelText(/password/i), {
    target: { value: 'password123' },
  });
  fireEvent.click(screen.getByRole('button', { name: /sign in|log in/i }));
}

describe('Auth Flow Integration', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockFetch.mockReset();
    sessionStorage.clear();
    localStorage.clear();
    useAuthStore.setState({
      isAuthenticated: false,
      isLoading: false,
      user: null,
    });
  });

  afterEach(() => {
    cleanup();
  });

  describe('Login → cookies set by server → access protected route (Req 1.2-1.4)', () => {
    it('login posts credentials with cookie credentials and stores no token', async () => {
      mockFetch.mockResolvedValueOnce(jsonOk({ user: USER }));

      renderWithI18n(<LoginPage />);
      fillAndSubmitLogin();

      await waitFor(() => {
        expect(useAuthStore.getState().isAuthenticated).toBe(true);
      });

      const [url, init] = mockFetch.mock.calls[0];
      expect(url).toBe('http://localhost:3001/auth/login');
      expect(init.method).toBe('POST');
      expect(init.credentials).toBe('include');
      // Nothing token-shaped is persisted anywhere reachable from JS.
      expect(localStorage.length).toBe(0);
      expect(sessionStorage.length).toBe(0);
    });

    it('login populates the auth store from the response user and redirects home', async () => {
      mockFetch.mockResolvedValueOnce(jsonOk({ user: USER }));

      renderWithI18n(<LoginPage />);
      fillAndSubmitLogin();

      await waitFor(() => {
        expect(mockPush).toHaveBeenCalledWith('/');
      });

      const state = useAuthStore.getState();
      expect(state.isAuthenticated).toBe(true);
      expect(state.user).toEqual({
        email: 'user@example.com',
        roles: ['candidate'],
      });
    });

    it('login with a stored redirect path returns the user there', async () => {
      sessionStorage.setItem('redirect_after_login', '/cv');
      mockFetch.mockResolvedValueOnce(jsonOk({ user: USER }));

      renderWithI18n(<LoginPage />);
      fillAndSubmitLogin();

      await waitFor(() => {
        expect(mockPush).toHaveBeenCalledWith('/cv');
      });
      expect(sessionStorage.getItem('redirect_after_login')).toBeNull();
    });

    it('a rejected login leaves the store signed out and surfaces the message', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 401,
        json: async () => ({ message: 'Invalid credentials' }),
      });

      renderWithI18n(<LoginPage />);
      fillAndSubmitLogin();

      await waitFor(() => {
        expect(screen.getByText('Invalid credentials')).toBeInTheDocument();
      });
      expect(useAuthStore.getState().isAuthenticated).toBe(false);
      expect(mockPush).not.toHaveBeenCalled();
    });

    it('AuthGuard renders protected content once /auth/me confirms the session', async () => {
      mockFetch.mockResolvedValue(jsonOk({ user: USER }));

      renderWithI18n(
        <AuthGuard>
          <div data-testid="protected">Protected Content</div>
        </AuthGuard>
      );

      await waitFor(() => {
        expect(screen.getByTestId('protected')).toBeInTheDocument();
      });
      expect(mockFetch.mock.calls[0][0]).toBe('http://localhost:3001/auth/me');
      expect(mockReplace).not.toHaveBeenCalled();
    });

    it('AuthGuard redirects to /login when the API reports no session', async () => {
      stubLocation('/dashboard');
      mockFetch.mockResolvedValue(jsonUnauthorized());

      renderWithI18n(
        <AuthGuard>
          <div data-testid="protected">Protected Content</div>
        </AuthGuard>
      );

      await waitFor(() => {
        expect(mockReplace).toHaveBeenCalledWith('/login');
      });
      expect(screen.queryByTestId('protected')).toBeNull();
    });
  });

  describe('Token refresh on 401 → original request retried (Req 4.1-4.2)', () => {
    it('rotates via cookie and replays the original request', async () => {
      mockFetch
        .mockResolvedValueOnce(jsonUnauthorized())
        .mockResolvedValueOnce(jsonOk({ user: USER }))
        .mockResolvedValueOnce(jsonOk({ data: 'protected resource' }));

      const response = await apiFetch('/some-protected-endpoint');

      expect(await response.json()).toEqual({ data: 'protected resource' });
      expect(mockFetch).toHaveBeenCalledTimes(3);

      const [refreshUrl, refreshInit] = mockFetch.mock.calls[1];
      expect(refreshUrl).toBe('http://localhost:3001/auth/refresh');
      expect(refreshInit.method).toBe('POST');
      // The refresh token rides in the cookie, so there is no request body.
      expect(refreshInit.body).toBeUndefined();
      expect(refreshInit.credentials).toBe('include');

      const [retryUrl, retryInit] = mockFetch.mock.calls[2];
      expect(retryUrl).toBe('http://localhost:3001/some-protected-endpoint');
      expect(retryInit.credentials).toBe('include');
      expect(new Headers(retryInit.headers).get('Authorization')).toBeNull();
    });

    it('keeps web storage empty across the whole refresh cycle', async () => {
      mockFetch
        .mockResolvedValueOnce(jsonUnauthorized())
        .mockResolvedValueOnce(jsonOk({ user: USER }))
        .mockResolvedValueOnce(jsonOk({ data: 'ok' }));

      await apiFetch('/some-protected-endpoint');

      expect(localStorage.length).toBe(0);
      expect(sessionStorage.length).toBe(0);
    });
  });

  describe('Refresh failure → redirect to /login (Req 4.3)', () => {
    it('redirects and remembers the attempted path when refresh fails', async () => {
      const hrefSetter = stubLocation('/dashboard');
      mockFetch
        .mockResolvedValueOnce(jsonUnauthorized('Token expired'))
        .mockResolvedValueOnce(jsonUnauthorized('Refresh token expired'));

      const response = await apiFetch('/some-protected-endpoint');

      expect(response.status).toBe(401);
      expect(hrefSetter).toHaveBeenCalledWith('/login');
      expect(sessionStorage.getItem('redirect_after_login')).toBe('/dashboard');
      // Only the redirect hint is stored — never a token.
      expect(localStorage.length).toBe(0);
      expect(sessionStorage.length).toBe(1);
    });
  });

  describe('Logout → session revoked → redirect to /login (Req 14.5)', () => {
    it('logout revokes server-side, resets the store and navigates to login', async () => {
      useAuthStore.setState({
        isAuthenticated: true,
        user: { email: 'user@example.com', roles: ['candidate'] },
      });
      const hrefSetter = stubLocation('/dashboard');
      mockFetch.mockResolvedValueOnce({ ok: true, status: 204 });

      await act(async () => {
        await useAuthStore.getState().logout();
      });

      const [url, init] = mockFetch.mock.calls[0];
      expect(url).toBe('http://localhost:3001/auth/logout');
      expect(init.method).toBe('POST');
      expect(init.credentials).toBe('include');

      const state = useAuthStore.getState();
      expect(state.isAuthenticated).toBe(false);
      expect(state.user).toBeNull();
      expect(hrefSetter).toHaveBeenCalledWith('/login');
    });

    it('logout still signs the user out locally when the request fails', async () => {
      useAuthStore.setState({
        isAuthenticated: true,
        user: { email: 'user@example.com', roles: ['candidate'] },
      });
      const hrefSetter = stubLocation('/dashboard');
      mockFetch.mockRejectedValueOnce(new Error('network down'));

      await act(async () => {
        await useAuthStore.getState().logout();
      });

      expect(useAuthStore.getState().isAuthenticated).toBe(false);
      expect(hrefSetter).toHaveBeenCalledWith('/login');
    });
  });
});
