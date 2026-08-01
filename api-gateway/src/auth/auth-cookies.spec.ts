import { ConfigService } from '@nestjs/config';
import type { CookieOptions, Request, Response } from 'express';
import {
  ACCESS_TOKEN_COOKIE,
  REFRESH_TOKEN_COOKIE,
  clearAuthCookies,
  extractAccessTokenFromCookie,
  parseCookieHeader,
  readCookie,
  setAccessTokenCookie,
  setRefreshTokenCookie,
} from './auth-cookies';

interface CookieCall {
  name: string;
  value: string;
  options: CookieOptions;
}

function makeConfig(overrides: Record<string, string> = {}): ConfigService {
  return {
    get: <T>(key: string, fallback?: T) =>
      (key in overrides ? overrides[key] : fallback) as T,
  } as unknown as ConfigService;
}

function makeResponse() {
  const set: CookieCall[] = [];
  const cleared: CookieCall[] = [];
  const res = {
    cookie: (name: string, value: string, options: CookieOptions) => {
      set.push({ name, value, options });
      return res;
    },
    clearCookie: (name: string, options: CookieOptions) => {
      cleared.push({ name, value: '', options });
      return res;
    },
  } as unknown as Response;
  return { res, set, cleared };
}

function makeRequest(cookies?: Record<string, string>): Request {
  return { cookies } as unknown as Request;
}

describe('auth-cookies', () => {
  describe('setAccessTokenCookie', () => {
    it('is httpOnly so JavaScript can never read the token', () => {
      const { res, set } = makeResponse();

      setAccessTokenCookie(res, makeConfig(), 'jwt-value', 900);

      expect(set).toHaveLength(1);
      expect(set[0].name).toBe(ACCESS_TOKEN_COOKIE);
      expect(set[0].value).toBe('jwt-value');
      expect(set[0].options.httpOnly).toBe(true);
    });

    it('is scoped to the whole app so every API call carries it', () => {
      const { res, set } = makeResponse();

      setAccessTokenCookie(res, makeConfig(), 'jwt', 900);

      expect(set[0].options.path).toBe('/');
    });

    it('translates the TTL from seconds to milliseconds', () => {
      const { res, set } = makeResponse();

      setAccessTokenCookie(res, makeConfig(), 'jwt', 900);

      expect(set[0].options.maxAge).toBe(900_000);
    });
  });

  describe('setRefreshTokenCookie', () => {
    it('is httpOnly', () => {
      const { res, set } = makeResponse();

      setRefreshTokenCookie(res, makeConfig(), 'refresh', 604_800);

      expect(set[0].name).toBe(REFRESH_TOKEN_COOKIE);
      expect(set[0].options.httpOnly).toBe(true);
    });

    it('is scoped to /auth so it does not ride along with normal API calls', () => {
      const { res, set } = makeResponse();

      setRefreshTokenCookie(res, makeConfig(), 'refresh', 604_800);

      expect(set[0].options.path).toBe('/auth');
    });

    it('lives as long as the Redis TTL', () => {
      const { res, set } = makeResponse();

      setRefreshTokenCookie(res, makeConfig(), 'refresh', 604_800);

      expect(set[0].options.maxAge).toBe(604_800_000);
    });
  });

  describe('security attributes', () => {
    it('defaults to SameSite=Lax', () => {
      const { res, set } = makeResponse();

      setAccessTokenCookie(res, makeConfig(), 'jwt', 900);

      expect(set[0].options.sameSite).toBe('lax');
    });

    it('is not Secure in development so http://localhost works', () => {
      const { res, set } = makeResponse();

      setAccessTokenCookie(
        res,
        makeConfig({ NODE_ENV: 'development' }),
        'jwt',
        900,
      );

      expect(set[0].options.secure).toBe(false);
    });

    it('is Secure in production', () => {
      const { res, set } = makeResponse();

      setAccessTokenCookie(
        res,
        makeConfig({ NODE_ENV: 'production' }),
        'jwt',
        900,
      );

      expect(set[0].options.secure).toBe(true);
    });

    it('forces Secure when SameSite=None, which browsers require', () => {
      const { res, set } = makeResponse();

      setAccessTokenCookie(
        res,
        makeConfig({ NODE_ENV: 'development', COOKIE_SAMESITE: 'none' }),
        'jwt',
        900,
      );

      expect(set[0].options.sameSite).toBe('none');
      expect(set[0].options.secure).toBe(true);
    });

    it('honours COOKIE_SECURE=true even outside production', () => {
      const { res, set } = makeResponse();

      setAccessTokenCookie(
        res,
        makeConfig({ NODE_ENV: 'development', COOKIE_SECURE: 'true' }),
        'jwt',
        900,
      );

      expect(set[0].options.secure).toBe(true);
    });

    it('accepts strict SameSite', () => {
      const { res, set } = makeResponse();

      setAccessTokenCookie(
        res,
        makeConfig({ COOKIE_SAMESITE: 'strict' }),
        'jwt',
        900,
      );

      expect(set[0].options.sameSite).toBe('strict');
    });

    it('falls back to lax for an unrecognised SameSite value', () => {
      const { res, set } = makeResponse();

      setAccessTokenCookie(
        res,
        makeConfig({ COOKIE_SAMESITE: 'banana' }),
        'jwt',
        900,
      );

      expect(set[0].options.sameSite).toBe('lax');
    });

    it('sets no domain by default, keeping the cookie host-only', () => {
      const { res, set } = makeResponse();

      setAccessTokenCookie(res, makeConfig(), 'jwt', 900);

      expect(set[0].options.domain).toBeUndefined();
    });

    it('applies COOKIE_DOMAIN when configured', () => {
      const { res, set } = makeResponse();

      setAccessTokenCookie(
        res,
        makeConfig({ COOKIE_DOMAIN: '.example.com' }),
        'jwt',
        900,
      );

      expect(set[0].options.domain).toBe('.example.com');
    });
  });

  describe('clearAuthCookies', () => {
    it('clears both cookies', () => {
      const { res, cleared } = makeResponse();

      clearAuthCookies(res, makeConfig());

      expect(cleared.map((c) => c.name)).toEqual([
        ACCESS_TOKEN_COOKIE,
        REFRESH_TOKEN_COOKIE,
      ]);
    });

    it('clears with the same paths used when setting, or the browser keeps them', () => {
      const { res, set, cleared } = makeResponse();

      setAccessTokenCookie(res, makeConfig(), 'jwt', 900);
      setRefreshTokenCookie(res, makeConfig(), 'refresh', 604_800);
      clearAuthCookies(res, makeConfig());

      expect(cleared[0].options.path).toBe(set[0].options.path);
      expect(cleared[1].options.path).toBe(set[1].options.path);
    });

    it('clears with matching sameSite/secure/domain attributes', () => {
      const config = makeConfig({
        COOKIE_SAMESITE: 'none',
        COOKIE_DOMAIN: '.example.com',
      });
      const { res, set, cleared } = makeResponse();

      setAccessTokenCookie(res, config, 'jwt', 900);
      clearAuthCookies(res, config);

      expect(cleared[0].options.sameSite).toBe(set[0].options.sameSite);
      expect(cleared[0].options.secure).toBe(set[0].options.secure);
      expect(cleared[0].options.domain).toBe(set[0].options.domain);
    });
  });

  describe('readCookie', () => {
    it('reads a present cookie', () => {
      expect(readCookie(makeRequest({ foo: 'bar' }), 'foo')).toBe('bar');
    });

    it('returns null for a missing cookie', () => {
      expect(readCookie(makeRequest({ foo: 'bar' }), 'other')).toBeNull();
    });

    it('returns null when cookie-parser did not run', () => {
      expect(readCookie(makeRequest(undefined), 'foo')).toBeNull();
    });

    it('treats an empty cookie value as absent', () => {
      expect(readCookie(makeRequest({ foo: '' }), 'foo')).toBeNull();
    });
  });

  describe('extractAccessTokenFromCookie', () => {
    it('pulls the access token out of the cookie jar', () => {
      const req = makeRequest({ [ACCESS_TOKEN_COOKIE]: 'jwt-value' });

      expect(extractAccessTokenFromCookie(req)).toBe('jwt-value');
    });

    it('ignores the refresh cookie', () => {
      const req = makeRequest({ [REFRESH_TOKEN_COOKIE]: 'refresh-value' });

      expect(extractAccessTokenFromCookie(req)).toBeNull();
    });

    it('returns null on an unauthenticated request', () => {
      expect(extractAccessTokenFromCookie(makeRequest({}))).toBeNull();
    });
  });

  describe('parseCookieHeader', () => {
    it('parses a multi-cookie header', () => {
      expect(parseCookieHeader('a=1; b=2; c=3')).toEqual({
        a: '1',
        b: '2',
        c: '3',
      });
    });

    it('parses a single cookie', () => {
      expect(parseCookieHeader('access_token=abc')).toEqual({
        access_token: 'abc',
      });
    });

    it('keeps JWT dots and dashes intact', () => {
      const jwt = 'eyJhbG.eyJzdWIi.Ss-w_R';

      expect(parseCookieHeader(`access_token=${jwt}`).access_token).toBe(jwt);
    });

    it('url-decodes values', () => {
      expect(parseCookieHeader('x=a%20b').x).toBe('a b');
    });

    it('keeps "=" inside a value', () => {
      expect(parseCookieHeader('x=YWJjZA==').x).toBe('YWJjZA==');
    });

    it('returns an empty object for a missing header', () => {
      expect(parseCookieHeader(undefined)).toEqual({});
      expect(parseCookieHeader('')).toEqual({});
    });

    it('skips malformed segments instead of throwing', () => {
      expect(parseCookieHeader('novalue; =noname; ok=1')).toEqual({ ok: '1' });
    });

    it('tolerates surrounding whitespace', () => {
      expect(parseCookieHeader('  a = 1 ;  b = 2 ')).toEqual({
        a: '1',
        b: '2',
      });
    });
  });
});
