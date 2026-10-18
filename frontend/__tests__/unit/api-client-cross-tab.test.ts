import { afterEach, describe, expect, it, vi } from 'vitest';

const USER = { id: 'u1', email: 'a@b.co', roles: ['candidate'] };

type Tab = typeof import('@/lib/api-client');

/** Each tab is its own module instance, so no in-tab promise is shared. */
async function openTab(): Promise<Tab> {
  vi.resetModules();
  return import('@/lib/api-client');
}

/** Sequential stand-in for navigator.locks: one holder per name at a time. */
function fakeLockManager() {
  const tails = new Map<string, Promise<unknown>>();
  return {
    request<T>(name: string, callback: () => Promise<T>): Promise<T> {
      const previous = tails.get(name) ?? Promise.resolve();
      const run = previous.then(() => callback());
      tails.set(
        name,
        run.catch(() => undefined),
      );
      return run;
    },
  };
}

/**
 * Shared cookie jar + a server that rotates on every refresh and refuses a
 * replayed token. The rotated cookie lands in the jar before the response
 * resolves, as in a real browser.
 */
function fakeRefreshServer() {
  const jar = { refresh: 'token-0' };
  const consumed = new Set<string>();
  const presented: string[] = [];
  let generation = 0;
  const fetchMock = vi.fn(async (url: string) => {
    if (!url.endsWith('/auth/refresh')) {
      return new Response('', { status: 404 });
    }
    const token = jar.refresh;
    presented.push(token);
    await new Promise((resolve) => setTimeout(resolve, 5));
    if (consumed.has(token)) {
      return new Response('', { status: 401 });
    }
    consumed.add(token);
    generation += 1;
    jar.refresh = `token-${generation}`;
    return new Response(JSON.stringify({ user: USER }), { status: 200 });
  });
  return { fetchMock, presented };
}

describe('refreshSession across tabs', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('serialises refresh with a Web Lock so only one request presents the old token', async () => {
    const server = fakeRefreshServer();
    vi.stubGlobal('fetch', server.fetchMock);
    vi.stubGlobal('navigator', { locks: fakeLockManager() });
    const tabA = await openTab();
    const tabB = await openTab();

    const [a, b] = await Promise.all([
      tabA.refreshSession(),
      tabB.refreshSession(),
    ]);

    expect(a).toEqual(USER);
    expect(b).toEqual(USER);
    expect(server.presented).toEqual(['token-0', 'token-1']);
  });

  it('still single-flights within one tab while holding the lock', async () => {
    const server = fakeRefreshServer();
    vi.stubGlobal('fetch', server.fetchMock);
    vi.stubGlobal('navigator', { locks: fakeLockManager() });
    const tab = await openTab();

    await Promise.all([tab.refreshSession(), tab.refreshSession()]);

    expect(server.presented).toEqual(['token-0']);
  });

  it('aborts a hung refresh so the cross-tab lock is released (review #17)', async () => {
    vi.useFakeTimers();
    try {
      const fetchMock = vi.fn(
        (_url: string, init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () =>
              reject(new DOMException('aborted', 'AbortError')),
            );
          }),
      );
      vi.stubGlobal('fetch', fetchMock);
      vi.stubGlobal('navigator', { locks: fakeLockManager() });
      const tabA = await openTab();
      const tabB = await openTab();

      const hung = tabA.refreshSession();
      const queued = tabB.refreshSession();
      await vi.advanceTimersByTimeAsync(15_000);
      await expect(hung).resolves.toBeNull();
      // Tab B got the lock only after A's request was aborted.
      await vi.advanceTimersByTimeAsync(15_000);
      await expect(queued).resolves.toBeNull();
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(fetchMock.mock.calls[0][1]?.signal?.aborted).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('falls back to an unguarded refresh when Web Locks are unavailable', async () => {
    const server = fakeRefreshServer();
    vi.stubGlobal('fetch', server.fetchMock);
    vi.stubGlobal('navigator', {});
    const tabA = await openTab();
    const tabB = await openTab();

    const results = await Promise.all([
      tabA.refreshSession(),
      tabB.refreshSession(),
    ]);

    // Known, accepted risk: without the lock both tabs replay the same token.
    expect(server.presented).toEqual(['token-0', 'token-0']);
    expect(results.filter((r) => r === null)).toHaveLength(1);
  });
});
