import { describe, it, expect, vi, beforeEach } from 'vitest';

const { apiFetch } = vi.hoisted(() => ({ apiFetch: vi.fn() }));
vi.mock('@/lib/api-client', () => ({
  apiFetch,
  endSession: vi.fn(),
  fetchSession: vi.fn(),
  onSessionRefreshed: vi.fn(),
}));

import { useAuthStore } from '@/stores/auth-store';

const json = (status: number, body: unknown) =>
  Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(body) } as Response);

describe('auth-store loginWithGoogle', () => {
  beforeEach(() => {
    apiFetch.mockReset();
    useAuthStore.setState({ isAuthenticated: false, user: null, isLoading: false });
  });

  it('posts the credential and stores the returned user (no tokens in JS)', async () => {
    apiFetch.mockReturnValue(json(200, { user: { id: 'u1', email: 'a@gmail.com', roles: ['candidate'] } }));

    await useAuthStore.getState().loginWithGoogle('id-token');

    const [path, init] = apiFetch.mock.calls[0];
    expect(path).toBe('/auth/google');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body)).toEqual({ credential: 'id-token' });
    const state = useAuthStore.getState();
    expect(state.isAuthenticated).toBe(true);
    expect(state.user).toEqual({ email: 'a@gmail.com', roles: ['candidate'] });
    expect(state.isLoading).toBe(false);
  });

  it('surfaces the server message (Account disabled) and stays signed out', async () => {
    apiFetch.mockReturnValue(json(403, { message: 'Account disabled' }));

    await expect(useAuthStore.getState().loginWithGoogle('t')).rejects.toThrow('Account disabled');

    expect(useAuthStore.getState().isAuthenticated).toBe(false);
    expect(useAuthStore.getState().isLoading).toBe(false);
  });
});
