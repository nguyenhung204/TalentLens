import { ConfigService } from '@nestjs/config';
import type { CookieOptions, Request, Response } from 'express';

export const ACCESS_TOKEN_COOKIE = 'access_token';
export const REFRESH_TOKEN_COOKIE = 'refresh_token';

/**
 * The refresh cookie is scoped to `/auth` so it is only ever sent to the
 * endpoints that need it, instead of riding along with every API call.
 */
const REFRESH_COOKIE_PATH = '/auth';
const ACCESS_COOKIE_PATH = '/';

type SameSite = 'lax' | 'strict' | 'none';

function resolveSameSite(configService: ConfigService): SameSite {
  const value = configService
    .get<string>('COOKIE_SAMESITE', 'lax')
    .toLowerCase();
  return value === 'none' || value === 'strict' ? value : 'lax';
}

function baseOptions(configService: ConfigService): CookieOptions {
  const sameSite = resolveSameSite(configService);
  const isProduction =
    configService.get<string>('NODE_ENV', 'development') === 'production';
  const secure =
    configService.get<string>('COOKIE_SECURE', '') === 'true' ||
    sameSite === 'none' || // SameSite=None is rejected by browsers without Secure
    isProduction;
  const domain = configService.get<string>('COOKIE_DOMAIN', '') || undefined;

  return { httpOnly: true, sameSite, secure, domain };
}

/**
 * Cookies are httpOnly on purpose: the browser attaches them automatically and
 * no JavaScript (ours or an injected script) can read the tokens.
 */
export function setAccessTokenCookie(
  res: Response,
  configService: ConfigService,
  token: string,
  ttlSeconds: number,
): void {
  res.cookie(ACCESS_TOKEN_COOKIE, token, {
    ...baseOptions(configService),
    path: ACCESS_COOKIE_PATH,
    maxAge: ttlSeconds * 1000,
  });
}

export function setRefreshTokenCookie(
  res: Response,
  configService: ConfigService,
  token: string,
  ttlSeconds: number,
): void {
  res.cookie(REFRESH_TOKEN_COOKIE, token, {
    ...baseOptions(configService),
    path: REFRESH_COOKIE_PATH,
    maxAge: ttlSeconds * 1000,
  });
}

export function clearAuthCookies(
  res: Response,
  configService: ConfigService,
): void {
  const options = baseOptions(configService);
  res.clearCookie(ACCESS_TOKEN_COOKIE, {
    ...options,
    path: ACCESS_COOKIE_PATH,
  });
  res.clearCookie(REFRESH_TOKEN_COOKIE, {
    ...options,
    path: REFRESH_COOKIE_PATH,
  });
}

/** A request after cookie-parser has run; `cookies` is absent without it. */
interface RequestWithCookies {
  cookies?: Record<string, unknown>;
}

/** Reads a cookie from a parsed request, tolerating a missing cookie-parser. */
export function readCookie(req: Request, name: string): string | null {
  const { cookies } = req as unknown as RequestWithCookies;
  const value = cookies?.[name];
  return typeof value === 'string' && value.length > 0 ? value : null;
}

/** Extracts the access token from the cookie jar of an incoming request. */
export function extractAccessTokenFromCookie(req: Request): string | null {
  return readCookie(req, ACCESS_TOKEN_COOKIE);
}

/** Parses a raw `Cookie` header — used by the WebSocket handshake. */
export function parseCookieHeader(
  header: string | undefined,
): Record<string, string> {
  if (!header) {
    return {};
  }
  return header.split(';').reduce<Record<string, string>>((acc, part) => {
    const separator = part.indexOf('=');
    if (separator < 1) {
      return acc;
    }
    const key = part.slice(0, separator).trim();
    const value = part.slice(separator + 1).trim();
    if (key && value) {
      acc[key] = decodeURIComponent(value);
    }
    return acc;
  }, {});
}
