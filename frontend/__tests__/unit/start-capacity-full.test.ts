import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startInterviewSession } from '@/features/interviews/api';
import { classifyStartFailure } from '@/lib/interview/start-failure';
import en from '@/lib/i18n/en.json';
import vi_ from '@/lib/i18n/vi.json';

describe('start interview CAPACITY_FULL', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('surfaces code and retryAfterSec from the 503 body', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          statusCode: 503,
          code: 'CAPACITY_FULL',
          message: 'All interview rooms are currently busy.',
          retryAfterSec: 45,
        }),
        { status: 503, headers: { 'Retry-After': '45' } },
      ),
    );

    await expect(startInterviewSession('s-31')).resolves.toEqual({
      ok: false,
      status: 503,
      message: 'All interview rooms are currently busy.',
      code: 'CAPACITY_FULL',
      retryAfterSec: 45,
    });
  });

  it('falls back to the Retry-After header when the body has no retryAfterSec', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ code: 'CAPACITY_FULL', message: 'busy' }), {
        status: 503,
        headers: { 'Retry-After': '20' },
      }),
    );
    const result = await startInterviewSession('s-31');
    expect(result).toMatchObject({ code: 'CAPACITY_FULL', retryAfterSec: 20 });
  });

  it('classifies capacity before the generic outage branch', () => {
    expect(
      classifyStartFailure({
        ok: false,
        status: 503,
        message: 'busy',
        code: 'CAPACITY_FULL',
        retryAfterSec: 45,
      }),
    ).toEqual({ kind: 'capacity_full', retryAfterSec: 45 });
    expect(
      classifyStartFailure({ ok: false, status: 503, message: null, code: 'CAPACITY_FULL' }),
    ).toEqual({ kind: 'capacity_full', retryAfterSec: 30 });
    expect(
      classifyStartFailure({ ok: false, status: 503, message: 'Service temporarily unavailable' }),
    ).toEqual({ kind: 'system' });
  });

  it('keeps the existing paused / terminal / unknown routing', () => {
    expect(
      classifyStartFailure({ ok: false, status: 400, message: 'Cannot start session in paused' }),
    ).toEqual({ kind: 'paused' });
    expect(
      classifyStartFailure({ ok: false, status: 400, message: 'Cannot start session in completed' }),
    ).toEqual({ kind: 'terminal' });
    expect(classifyStartFailure({ ok: false, status: 500, message: 'boom' })).toEqual({
      kind: 'unknown',
    });
  });

  it('has the capacityFull message in both locales with a seconds placeholder', () => {
    const enMsg = (en as Record<string, string>)['interview.capacityFull'];
    const viMsg = (vi_ as Record<string, string>)['interview.capacityFull'];
    expect(enMsg).toContain('{seconds}');
    expect(viMsg).toContain('{seconds}');
  });
});
