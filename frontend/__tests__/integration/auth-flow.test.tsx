import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup, act } from '@testing-library/react';
import React from 'react';

/**
 * Integration test: Auth flow end-to-end.
 *
 * Validates:
 * - Login with credentials → tokens stored → can access protected routes
 * - Token refresh on 401 → original request retried
 * - Refresh failure → tokens cleared → redirect to /login
 * - Logout → tokens cleared → redirect to /login
 *
 * Requirements: 1.2-1.4, 4.1-4.3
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
import { setToken, setRefreshToken, getToken, getRefreshToken, clearTokens, apiFetch } from '@/lib/api-client';
import { useAuthStore } from '@/stores/auth-store';
import { AuthGuard } from '@/components/auth-guard';
import LoginPage from '@/app/(public)/login/page';

function renderWithI18n(ui: React.ReactElement) {
  return render(<I18nProvider>{ui}</I18nProvider>);
}

/**
 * Helper: creates a valid JWT token with given payload.
 */
function createJwt(payload: Record<string, unknown>): string {
  const header = btoa(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = btoa(JSON.stringify(payload));
  const signature = 'test-signature';
  return `${header}.${body}.${signature}`;
}

describe('Auth Flow Integration', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockFetch.mockReset();
    sessionStorage.clear();
    localStorage.clear();
    clearTokens();
    // Reset auth store state
    useAuthStore.setState({
      isAuthenticated: false,
      isLoading: false,
      user: null,
    });
  });

  afterEach(() => {
    cleanup();
  });

  describe('Login → store tokens → access protected route (Req 1.2-1.4)', () => {
    it('login submits credentials, stores tokens, and redirects to dashboard', async () => {
      const accessToken = createJwt({
        email: 'user@example.com',
        roles: ['candidate'],
        exp: Math.floor(Date.now() / 1000) + 3600,
      });
      const refreshTokenValue = 'mock-refresh-token';

      // Mock the login API response
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          accessToken,
          refreshToken: refreshTokenValue,
        }),
      });

      renderWithI18n(<LoginPage />);

      // Fill in the form
      const emailInput = screen.getByLabelText(/email/i);
      const passwordInput = screen.getByLabelText(/password/i);
      const submitButton = screen.getByRole('button', { name: /sign in|log in/i });

      fireEvent.change(emailInput, { target: { value: 'user@example.com' } });
      fireEvent.change(passwordInput, { target: { value: 'password123' } });
      fireEvent.click(submitButton);

      await waitFor(() => {
        // Check that tokens are stored
        expect(getToken()).toBe(accessToken);
        expect(getRefreshToken()).toBe(refreshTokenValue);
      });

      // Should redirect to dashboard
      await waitFor(() => {
        expect(mockPush).toHaveBeenCalledWith('/dashboard');
      });

      // Auth store should be updated
      const state = useAuthStore.getState();
      expect(state.isAuthenticated).toBe(true);
      expect(state.user?.email).toBe('user@example.com');
    });

    it('login with stored redirect path redirects to that path', async () => {
      const accessToken = createJwt({
        email: 'user@example.com',
        roles: ['candidate'],
        exp: Math.floor(Date.now() / 1000) + 3600,
      });

      // Simulate redirect was stored (e.g. from AuthGuard)
      sessionStorage.setItem('redirect_after_login', '/cv');

      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          accessToken,
          refreshToken: 'refresh-token',
        }),
      });

      renderWithI18n(<LoginPage />);

      const emailInput = screen.getByLabelText(/email/i);
      const passwordInput = screen.getByLabelText(/password/i);
      const submitButton = screen.getByRole('button', { name: /sign in|log in/i });

      fireEvent.change(emailInput, { target: { value: 'user@example.com' } });
      fireEvent.change(passwordInput, { target: { value: 'password123' } });
      fireEvent.click(submitButton);

      await waitFor(() => {
        expect(mockPush).toHaveBeenCalledWith('/cv');
      });

      // redirect path should be cleared from sessionStorage
      expect(sessionStorage.getItem('redirect_after_login')).toBeNull();
    });

    it('after successful login, AuthGuard renders protected content', async () => {
      // Set up valid token in storage (simulating post-login state)
      const accessToken = createJwt({
        email: 'user@example.com',
        roles: ['candidate'],
        exp: Math.floor(Date.now() / 1000) + 3600,
      });
      setToken(accessToken);

      // Set the auth store to authenticated
      useAuthStore.setState({
        isAuthenticated: true,
        user: { email: 'user@example.com', roles: ['candidate'] },
      });

      renderWithI18n(
        <AuthGuard>
          <div data-testid="protected">Protected Content</div>
        </AuthGuard>
      );

      await waitFor(() => {
        expect(screen.getByTestId('protected')).toBeInTheDocument();
      });
    });
  });

  describe('Token refresh on 401 → original request retried (Req 4.1-4.2)', () => {
    it('retries original request with new token after successful refresh', async () => {
      const oldToken = createJwt({
        email: 'user@example.com',
        roles: ['candidate'],
        exp: Math.floor(Date.now() / 1000) + 3600,
      });
      const newAccessToken = createJwt({
        email: 'user@example.com',
        roles: ['candidate'],
        exp: Math.floor(Date.now() / 1000) + 7200,
      });

      setToken(oldToken);
      setRefreshToken('stored-refresh-token');

      // First call returns 401
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 401,
        json: async () => ({ message: 'Unauthorized' }),
      });

      // Refresh call succeeds
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          accessToken: newAccessToken,
          refreshToken: 'new-refresh-token',
        }),
      });

      // Retried call succeeds
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ data: 'protected resource' }),
      });

      const response = await apiFetch('/some-protected-endpoint');
      const data = await response.json();

      expect(data).toEqual({ data: 'protected resource' });

      // Verify refresh was called
      expect(mockFetch).toHaveBeenCalledTimes(3);

      // Check second call was to refresh endpoint
      const refreshCall = mockFetch.mock.calls[1];
      expect(refreshCall[0]).toContain('/auth/refresh');
      expect(JSON.parse(refreshCall[1]?.body as string)).toEqual({
        refreshToken: 'stored-refresh-token',
      });

      // New token should be stored
      expect(getToken()).toBe(newAccessToken);
      expect(getRefreshToken()).toBe('new-refresh-token');

      // Retried call should use new token
      const retryCall = mockFetch.mock.calls[2];
      const retryHeaders = retryCall[1]?.headers as Headers;
      expect(retryHeaders.get('Authorization')).toBe(`Bearer ${newAccessToken}`);
    });
  });

  describe('Refresh failure → tokens cleared → redirect to /login (Req 4.3)', () => {
    it('clears tokens and redirects when refresh fails', async () => {
      const oldToken = createJwt({
        email: 'user@example.com',
        roles: ['candidate'],
        exp: Math.floor(Date.now() / 1000) + 3600,
      });

      setToken(oldToken);
      setRefreshToken('expired-refresh-token');

      // Capture window.location.href assignment
      const locationHrefSetter = vi.fn();
      Object.defineProperty(window, 'location', {
        value: {
          ...window.location,
          pathname: '/dashboard',
          href: 'http://localhost/dashboard',
        },
        writable: true,
        configurable: true,
      });
      Object.defineProperty(window.location, 'href', {
        set: locationHrefSetter,
        get: () => 'http://localhost/dashboard',
        configurable: true,
      });

      // First call returns 401
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 401,
        json: async () => ({ message: 'Token expired' }),
      });

      // Refresh call also fails
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 401,
        json: async () => ({ message: 'Refresh token expired' }),
      });

      await apiFetch('/some-protected-endpoint');

      // Tokens should be cleared
      expect(getToken()).toBeNull();
      expect(getRefreshToken()).toBeNull();

      // Should redirect to login
      expect(locationHrefSetter).toHaveBeenCalledWith('/login');

      // Should store redirect path
      expect(sessionStorage.getItem('redirect_after_login')).toBe('/dashboard');
    });
  });

  describe('Logout → tokens cleared → redirect to /login (Req 14.5)', () => {
    it('logout clears all tokens and navigates to login', () => {
      const accessToken = createJwt({
        email: 'user@example.com',
        roles: ['candidate'],
        exp: Math.floor(Date.now() / 1000) + 3600,
      });

      setToken(accessToken);
      setRefreshToken('refresh-token-value');

      // Set auth store as authenticated
      useAuthStore.setState({
        isAuthenticated: true,
        user: { email: 'user@example.com', roles: ['candidate'] },
      });

      // Capture window.location.href assignment
      const locationHrefSetter = vi.fn();
      Object.defineProperty(window, 'location', {
        value: { pathname: '/dashboard', href: 'http://localhost/dashboard' },
        writable: true,
        configurable: true,
      });
      Object.defineProperty(window.location, 'href', {
        set: locationHrefSetter,
        get: () => 'http://localhost/dashboard',
        configurable: true,
      });

      // Call logout
      act(() => {
        useAuthStore.getState().logout();
      });

      // Tokens should be cleared
      expect(getToken()).toBeNull();
      expect(getRefreshToken()).toBeNull();

      // Auth state should be reset
      const state = useAuthStore.getState();
      expect(state.isAuthenticated).toBe(false);
      expect(state.user).toBeNull();

      // Should redirect to /login
      expect(locationHrefSetter).toHaveBeenCalledWith('/login');
    });
  });
});
