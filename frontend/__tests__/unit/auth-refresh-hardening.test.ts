import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  apiFetch,
  LOGIN_NOTICE_KEY,
  onSessionRefreshed,
  refreshSession,
} from '@/lib/api-client';
import { useAuthStore } from '@/stores/auth-store';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const USER = { id: 'u1', email: 'a@b.co', roles: ['candidate', 'recruiter'] };

describe('silent refresh hardening (job 006)', () => {
  const mockFetch = vi.fn();
  beforeEach(() => {
    mockFetch.mockReset();
    vi.stubGlobal('fetch', mockFetch);
    sessionStorage.clear();
    useAuthStore.setState({ isAuthenticated: false, isLoading: false, user: null });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('AC4.4: a listener that throws does not stop the next one or null the refresh', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const second = vi.fn();
    const off1 = onSessionRefreshed(() => {
      throw new Error('listener boom');
    });
    const off2 = onSessionRefreshed(second);
    mockFetch.mockResolvedValueOnce(json({ user: USER }));
    try {
      await expect(refreshSession()).resolves.toEqual(USER);
      expect(second).toHaveBeenCalledWith(USER);
      expect(warn).toHaveBeenCalled();
    } finally {
      off1();
      off2();
    }
  });

  it('AC4.5: no listener effect while signed out; a refresh during logout cannot sign the store back in', async () => {
    // Not signed in: the store is left alone.
    mockFetch.mockResolvedValueOnce(json({ user: USER }));
    await refreshSession();
    expect(useAuthStore.getState()).toMatchObject({ isAuthenticated: false, user: null });

    // Signed in, logout started but its request hangs.
    useAuthStore.setState({ isAuthenticated: true, user: { email: USER.email, roles: ['candidate'] } });
    vi.stubGlobal('window', { location: { href: '' }, sessionStorage: globalThis.sessionStorage });
    let finishLogout: (r: Response) => void = () => undefined;
    mockFetch.mockImplementationOnce(() => new Promise<Response>((resolve) => { finishLogout = resolve; }));
    const loggingOut = useAuthStore.getState().logout();

    mockFetch.mockResolvedValueOnce(json({ user: USER }));
    await refreshSession();
    expect(useAuthStore.getState().user?.roles).toEqual(['candidate']);

    finishLogout(json({}));
    await loggingOut;
    expect(useAuthStore.getState()).toMatchObject({ isAuthenticated: false, user: null });

    // A refresh landing after logout finished must not bring the user back.
    mockFetch.mockResolvedValueOnce(json({ user: USER }));
    await refreshSession();
    expect(useAuthStore.getState()).toMatchObject({ isAuthenticated: false, user: null });
  });

  it('AC4.6: a refresh refused with "Account disabled" leaves the account_disabled notice', async () => {
    const location = { href: '', pathname: '/admin/monitor' };
    vi.stubGlobal('window', { location, sessionStorage: globalThis.sessionStorage });
    mockFetch
      .mockResolvedValueOnce(json({ message: 'Unauthorized' }, 401))
      .mockResolvedValueOnce(json({ message: 'Account disabled' }, 401));
    await apiFetch('/admin/ops/status');
    expect(sessionStorage.getItem(LOGIN_NOTICE_KEY)).toBe('account_disabled');
    expect(location.href).toBe('/login');
  });

  it('AC4.6: the reason is per rotation: a later plain refresh failure has no notice', async () => {
    const location = { href: '', pathname: '/admin/monitor' };
    vi.stubGlobal('window', { location, sessionStorage: globalThis.sessionStorage });
    mockFetch
      .mockResolvedValueOnce(json({ message: 'Unauthorized' }, 401))
      .mockResolvedValueOnce(json({ message: 'Account disabled' }, 401));
    await apiFetch('/a');
    sessionStorage.clear();
    mockFetch
      .mockResolvedValueOnce(json({ message: 'Unauthorized' }, 401))
      .mockResolvedValueOnce(json({ message: 'Invalid refresh token' }, 401));
    await apiFetch('/b');
    expect(sessionStorage.getItem(LOGIN_NOTICE_KEY)).toBeNull();
  });

  it('AC4.6: "Session revoked" on the original 401 still wins', async () => {
    const location = { href: '', pathname: '/x' };
    vi.stubGlobal('window', { location, sessionStorage: globalThis.sessionStorage });
    mockFetch
      .mockResolvedValueOnce(json({ message: 'Session revoked' }, 401))
      .mockResolvedValueOnce(json({ message: 'Account disabled' }, 401));
    await apiFetch('/x');
    expect(sessionStorage.getItem(LOGIN_NOTICE_KEY)).toBe('session_revoked');
  });
});
