import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { apiFetch, LOGIN_NOTICE_KEY } from '@/lib/api-client';

/**
 * Tester (job 005, round 2): the "session revoked" login notice must only
 * follow a 401 whose body says `Session revoked`. An ordinary expired session
 * (or a body that is not JSON) goes to login without the notice; the builder's
 * test only covered the positive case.
 */
describe('login notice only for revoked sessions', () => {
  const mockFetch = vi.fn();
  let location: { href: string; pathname: string };

  beforeEach(() => {
    mockFetch.mockReset();
    vi.stubGlobal('fetch', mockFetch);
    location = { href: '', pathname: '/admin/monitor' };
    vi.stubGlobal('window', { location, sessionStorage: globalThis.sessionStorage });
    sessionStorage.clear();
  });
  afterEach(() => vi.unstubAllGlobals());

  it.each([
    ['expired token', JSON.stringify({ message: 'Invalid or expired token' })],
    ['non-JSON body', '<html>401</html>'],
    ['message lookalike', JSON.stringify({ message: 'session revoked ' })],
  ])('%s: redirect to login without the notice', async (_label, body) => {
    mockFetch
      .mockResolvedValueOnce(new Response(body, { status: 401 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ message: 'Invalid refresh token' }), { status: 401 }));
    await apiFetch('/admin/ops/status');
    expect(location.href).toBe('/login');
    expect(sessionStorage.getItem(LOGIN_NOTICE_KEY)).toBeNull();
  });

  it('the caller can still read the original 401 body after the notice check', async () => {
    mockFetch
      .mockResolvedValueOnce(new Response(JSON.stringify({ message: 'Session revoked' }), { status: 401 }))
      .mockResolvedValueOnce(new Response('{}', { status: 401 }));
    const res = await apiFetch('/admin/ops/status');
    expect(res.status).toBe(401);
    await expect(res.json()).resolves.toEqual({ message: 'Session revoked' });
  });
});
