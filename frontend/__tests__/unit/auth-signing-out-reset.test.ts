import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { refreshSession } from '@/lib/api-client';
import { useAuthStore } from '@/stores/auth-store';

// Tester (job 006): the signingOut flag must not outlive a logout once the user signs in again.
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const USER = { id: 'u1', email: 'a@b.co', roles: ['candidate'] };
const REFRESHED = { ...USER, roles: ['candidate', 'recruiter'] };

describe('signingOut flag is cleared by a real sign-in (deviation 7)', () => {
  const mockFetch = vi.fn();
  beforeEach(() => {
    mockFetch.mockReset();
    vi.stubGlobal('fetch', mockFetch);
    sessionStorage.clear();
    useAuthStore.setState({ isAuthenticated: true, isLoading: false, user: { email: USER.email, roles: ['candidate'] } });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  async function logoutThenSignIn(signIn: () => Promise<unknown>) {
    vi.stubGlobal('window', { location: { href: '', pathname: '/' }, sessionStorage: globalThis.sessionStorage });
    mockFetch.mockResolvedValueOnce(json({}));
    await useAuthStore.getState().logout();
    expect(useAuthStore.getState().isAuthenticated).toBe(false);
    await signIn();
    expect(useAuthStore.getState().isAuthenticated).toBe(true);
    mockFetch.mockResolvedValueOnce(json({ user: REFRESHED }));
    await refreshSession();
  }

  it('login after logout: a later silent refresh updates the store again', async () => {
    await logoutThenSignIn(async () => {
      mockFetch.mockResolvedValueOnce(json({ user: USER }));
      await useAuthStore.getState().login('a@b.co', 'x');
    });
    expect(useAuthStore.getState().user?.roles).toEqual(['candidate', 'recruiter']);
  });

  it('restoreSession after logout: a later silent refresh updates the store again', async () => {
    await logoutThenSignIn(async () => {
      mockFetch.mockResolvedValueOnce(json({ user: USER }));
      await useAuthStore.getState().restoreSession();
    });
    expect(useAuthStore.getState().user?.roles).toEqual(['candidate', 'recruiter']);
  });
});
