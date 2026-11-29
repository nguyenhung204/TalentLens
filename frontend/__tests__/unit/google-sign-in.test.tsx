import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, cleanup, act } from '@testing-library/react';
import React from 'react';

const mockPush = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: mockPush }),
}));

const { mockApiFetch, mockLoginWithGoogle, mockGetAuthState } = vi.hoisted(() => ({
  mockApiFetch: vi.fn(),
  mockLoginWithGoogle: vi.fn(),
  mockGetAuthState: vi.fn(),
}));

vi.mock('@/lib/api-client', () => ({
  apiFetch: mockApiFetch,
  LOGIN_NOTICE_KEY: 'login_notice',
  LOGIN_NOTICE_REVOKED: 'session_revoked',
  LOGIN_NOTICE_DISABLED: 'account_disabled',
}));

vi.mock('@/stores/auth-store', () => ({
  useAuthStore: Object.assign(
    () => ({ login: vi.fn(), loginWithGoogle: mockLoginWithGoogle, isLoading: false }),
    { getState: mockGetAuthState },
  ),
}));

import { I18nProvider } from '@/lib/i18n';
import LoginPage from '@/app/(public)/login/page';

type GsiCallback = (response: { credential?: string }) => void;
let gsiCallback: GsiCallback | null = null;
const initialize = vi.fn((config: { callback: GsiCallback }) => {
  gsiCallback = config.callback;
});
const renderButton = vi.fn((parent: HTMLElement) => {
  const button = document.createElement('button');
  button.textContent = 'Sign in with Google';
  parent.appendChild(button);
});

const configResponse = (body: unknown, ok = true) =>
  Promise.resolve({ ok, json: () => Promise.resolve(body) } as Response);

function renderLogin() {
  return render(
    <I18nProvider>
      <LoginPage />
    </I18nProvider>,
  );
}

describe('Login with Google', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    gsiCallback = null;
    sessionStorage.clear();
    mockGetAuthState.mockReturnValue({ user: { email: 'a@gmail.com', roles: ['candidate'] } });
    window.google = { accounts: { id: { initialize, renderButton } } };
  });
  afterEach(() => {
    cleanup();
    delete window.google;
  });

  it('shows the Google button with the configured client id', async () => {
    mockApiFetch.mockReturnValue(configResponse({ enabled: true, clientId: 'cid.apps.googleusercontent.com' }));
    renderLogin();

    expect(await screen.findByRole('button', { name: /sign in with google/i })).toBeInTheDocument();
    expect(initialize).toHaveBeenCalledWith(
      expect.objectContaining({ client_id: 'cid.apps.googleusercontent.com' }),
    );
  });

  it.each([
    ['disabled', { enabled: false, clientId: null }, true],
    ['config request failing', {}, false],
  ])('hides the button and keeps password login when %s', async (_label, body, ok) => {
    mockApiFetch.mockReturnValue(configResponse(body, ok));
    renderLogin();

    await waitFor(() => expect(mockApiFetch).toHaveBeenCalledWith('/auth/google/config'));
    expect(screen.queryByTestId('google-signin')).not.toBeInTheDocument();
    expect(screen.getByLabelText(/password/i)).toBeInTheDocument();
    expect(initialize).not.toHaveBeenCalled();
  });

  it('stays hidden when the config call throws', async () => {
    mockApiFetch.mockRejectedValue(new Error('offline'));
    renderLogin();
    await waitFor(() => expect(mockApiFetch).toHaveBeenCalled());
    expect(screen.queryByTestId('google-signin')).not.toBeInTheDocument();
    expect(screen.getByLabelText(/password/i)).toBeInTheDocument();
  });

  it('sends the credential to the store and honours redirect_after_login', async () => {
    mockApiFetch.mockReturnValue(configResponse({ enabled: true, clientId: 'cid' }));
    mockLoginWithGoogle.mockResolvedValue(undefined);
    sessionStorage.setItem('redirect_after_login', '/i/abc');
    renderLogin();
    await screen.findByRole('button', { name: /sign in with google/i });

    await act(async () => {
      gsiCallback?.({ credential: 'google-id-token' });
    });

    expect(mockLoginWithGoogle).toHaveBeenCalledWith('google-id-token');
    expect(mockPush).toHaveBeenCalledWith('/i/abc');
    expect(sessionStorage.getItem('redirect_after_login')).toBeNull();
  });

  it('routes by role when there is no stored redirect', async () => {
    mockApiFetch.mockReturnValue(configResponse({ enabled: true, clientId: 'cid' }));
    mockLoginWithGoogle.mockResolvedValue(undefined);
    mockGetAuthState.mockReturnValue({ user: { email: 'h@acme.vn', roles: ['candidate', 'recruiter'] } });
    renderLogin();
    await screen.findByRole('button', { name: /sign in with google/i });

    await act(async () => {
      gsiCallback?.({ credential: 'tok' });
    });

    expect(mockPush).toHaveBeenCalledWith('/jobs');
  });

  it.each([
    ['Account disabled', /locked|khóa/i],
    ['Google sign-in is not available for this account', /cannot sign in with google|không đăng nhập được bằng google/i],
    ['Google account email is not verified', /not verified|chưa được xác minh/i],
    ['Invalid Google credential', /could not sign in with google|không đăng nhập được bằng google/i],
  ])('shows a clear error for "%s" and does not navigate', async (message, pattern) => {
    mockApiFetch.mockReturnValue(configResponse({ enabled: true, clientId: 'cid' }));
    mockLoginWithGoogle.mockRejectedValue(new Error(message));
    renderLogin();
    await screen.findByRole('button', { name: /sign in with google/i });

    await act(async () => {
      gsiCallback?.({ credential: 'tok' });
    });

    expect(await screen.findByRole('alert')).toHaveTextContent(pattern);
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('ignores a callback without a credential', async () => {
    mockApiFetch.mockReturnValue(configResponse({ enabled: true, clientId: 'cid' }));
    renderLogin();
    await screen.findByRole('button', { name: /sign in with google/i });

    await act(async () => {
      gsiCallback?.({});
    });

    expect(mockLoginWithGoogle).not.toHaveBeenCalled();
  });
});
