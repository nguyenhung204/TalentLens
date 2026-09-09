import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useAuthStore } from '@/stores/auth-store';

const USER = {
  id: 'user-1',
  email: 'candidate@example.com',
  roles: ['candidate'],
};

describe('auth store session restore', () => {
  beforeEach(() => {
    useAuthStore.setState({
      isAuthenticated: false,
      isLoading: false,
      user: null,
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('shares one session probe across concurrent guards', async () => {
    let resolveFetch: ((response: Response) => void) | undefined;
    const fetchMock = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          resolveFetch = resolve;
        }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const firstGuard = useAuthStore.getState().restoreSession();
    const secondGuard = useAuthStore.getState().restoreSession();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(useAuthStore.getState().isLoading).toBe(true);

    resolveFetch?.(
      new Response(JSON.stringify({ user: USER }), { status: 200 }),
    );

    await expect(Promise.all([firstGuard, secondGuard])).resolves.toEqual([
      true,
      true,
    ]);
    expect(useAuthStore.getState()).toMatchObject({
      isAuthenticated: true,
      isLoading: false,
      user: { email: USER.email, roles: USER.roles },
    });
  });

  it('leaves the store in a terminal anonymous state when the probe fails', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));

    await expect(useAuthStore.getState().restoreSession()).resolves.toBe(false);
    expect(useAuthStore.getState()).toMatchObject({
      isAuthenticated: false,
      isLoading: false,
      user: null,
    });
  });
});
