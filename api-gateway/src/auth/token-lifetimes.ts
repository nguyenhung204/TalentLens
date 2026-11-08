/**
 * Lifetimes of every access token the gateway signs. Kept in `auth/` so the
 * signer (invite claim) and the session-revocation marker read one value.
 */

/** Scoped interview JWT issued on invite claim (carries the user's roles). */
export const SCOPED_SESSION_TTL_SECONDS = 2 * 60 * 60; // 2 hours

/** Margin kept on the revocation marker past the longest token lifetime. */
export const REVOCATION_MARKER_MARGIN_SECONDS = 60;

/**
 * Seconds a revocation marker must live: past the longest-lived access token
 * any code path signs (regular access TTL or the scoped invite token).
 */
export function revocationMarkerTtlSeconds(accessTtlSeconds: number): number {
  return (
    Math.max(accessTtlSeconds, SCOPED_SESSION_TTL_SECONDS) +
    REVOCATION_MARKER_MARGIN_SECONDS
  );
}
