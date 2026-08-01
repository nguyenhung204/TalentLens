import { ForbiddenException } from '@nestjs/common';
import type { Request } from 'express';
import { assertTrustedCookieOrigin } from './cookie-csrf';

function makeReq(headers: Record<string, string | undefined> = {}): Request {
  return { headers } as unknown as Request;
}

describe('assertTrustedCookieOrigin', () => {
  const prevSameSite = process.env.COOKIE_SAMESITE;
  const prevCors = process.env.CORS_ORIGINS;

  afterEach(() => {
    if (prevSameSite === undefined) {
      delete process.env.COOKIE_SAMESITE;
    } else {
      process.env.COOKIE_SAMESITE = prevSameSite;
    }
    if (prevCors === undefined) {
      delete process.env.CORS_ORIGINS;
    } else {
      process.env.CORS_ORIGINS = prevCors;
    }
  });

  it('is a no-op when SameSite is not none', () => {
    process.env.COOKIE_SAMESITE = 'lax';
    expect(() =>
      assertTrustedCookieOrigin(makeReq({ origin: 'https://evil.example' })),
    ).not.toThrow();
  });

  it('allows a CORS-listed Origin when SameSite=none', () => {
    process.env.COOKIE_SAMESITE = 'none';
    process.env.CORS_ORIGINS = 'https://app.example';
    expect(() =>
      assertTrustedCookieOrigin(
        makeReq({ origin: 'https://app.example' }),
      ),
    ).not.toThrow();
  });

  it('rejects an untrusted Origin when SameSite=none', () => {
    process.env.COOKIE_SAMESITE = 'none';
    process.env.CORS_ORIGINS = 'https://app.example';
    expect(() =>
      assertTrustedCookieOrigin(
        makeReq({ origin: 'https://evil.example' }),
      ),
    ).toThrow(ForbiddenException);
  });

  it('rejects missing Origin/Referer when SameSite=none', () => {
    process.env.COOKIE_SAMESITE = 'none';
    process.env.CORS_ORIGINS = 'https://app.example';
    expect(() => assertTrustedCookieOrigin(makeReq())).toThrow(
      ForbiddenException,
    );
  });
});
