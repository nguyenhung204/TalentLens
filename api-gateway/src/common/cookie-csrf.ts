import { ForbiddenException } from '@nestjs/common';
import type { Request } from 'express';
import { getCorsOrigins } from './cors-origins';

/**
 * Cookie-auth POSTs (refresh / logout) are vulnerable to cross-site CSRF when
 * `COOKIE_SAMESITE=none`. Reject requests whose Origin/Referer is outside the
 * credentialed CORS allowlist. Same-site deployments with `lax`/`strict` still
 * benefit from the check when a browser sends Origin.
 */
export function assertTrustedCookieOrigin(req: Request): void {
  const sameSite = (process.env.COOKIE_SAMESITE || 'lax').toLowerCase();
  // Lax/strict already block cross-site POSTs from carrying cookies.
  if (sameSite !== 'none') {
    return;
  }

  const allowed = new Set(getCorsOrigins());
  const origin = req.headers.origin?.trim();
  if (origin) {
    if (!allowed.has(origin)) {
      throw new ForbiddenException('Untrusted Origin for cookie auth');
    }
    return;
  }

  const referer = req.headers.referer?.trim();
  if (referer) {
    try {
      const refererOrigin = new URL(referer).origin;
      if (!allowed.has(refererOrigin)) {
        throw new ForbiddenException('Untrusted Referer for cookie auth');
      }
      return;
    } catch (error) {
      if (error instanceof ForbiddenException) {
        throw error;
      }
      throw new ForbiddenException('Untrusted Referer for cookie auth');
    }
  }

  throw new ForbiddenException(
    'Missing Origin for cross-site cookie auth',
  );
}
