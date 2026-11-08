/**
 * Bounds for admin edits of rate_limit_config (job 005 D11, I10). Pure.
 * Keep each dotted literal on a line of its own (contract scanner).
 */
export const AUDIT_RATE_LIMIT_UPDATE = 'rate_limit.update';
export const AUDIT_ENTITY_RATE_LIMIT = 'rate_limit_config';

export const CATCH_ALL_PATTERN = '/*';
export const MAX_REQUESTS_MIN = 1;
export const MAX_REQUESTS_MAX = 100_000;
export const WINDOW_SECONDS_MIN = 1;
export const WINDOW_SECONDS_MAX = 86_400;
/** The catch-all row must allow at least one request per second on average. */
export const CATCH_ALL_MIN_PER_SECOND = 1;

export interface RateLimitValues {
  maxRequests: number;
  windowSeconds: number;
  exempt: boolean;
}

export type RateLimitPatch = Partial<RateLimitValues>;

export function isCatchAll(endpointPattern: string): boolean {
  return endpointPattern === CATCH_ALL_PATTERN;
}

function isIntIn(value: number, min: number, max: number): boolean {
  return Number.isInteger(value) && value >= min && value <= max;
}

/**
 * Merge `patch` onto `current` and check every bound. Returns the merged
 * values, or a human-readable reason when the result is not allowed.
 */
export function applyRateLimitPatch(
  endpointPattern: string,
  current: RateLimitValues,
  patch: RateLimitPatch,
): { ok: true; values: RateLimitValues } | { ok: false; reason: string } {
  if (
    patch.maxRequests === undefined &&
    patch.windowSeconds === undefined &&
    patch.exempt === undefined
  ) {
    return { ok: false, reason: 'Nothing to change' };
  }
  const values: RateLimitValues = {
    maxRequests: patch.maxRequests ?? current.maxRequests,
    windowSeconds: patch.windowSeconds ?? current.windowSeconds,
    exempt: patch.exempt ?? current.exempt,
  };
  if (!isIntIn(values.maxRequests, MAX_REQUESTS_MIN, MAX_REQUESTS_MAX)) {
    return {
      ok: false,
      reason: `maxRequests must be an integer between ${MAX_REQUESTS_MIN} and ${MAX_REQUESTS_MAX}`,
    };
  }
  if (!isIntIn(values.windowSeconds, WINDOW_SECONDS_MIN, WINDOW_SECONDS_MAX)) {
    return {
      ok: false,
      reason: `windowSeconds must be an integer between ${WINDOW_SECONDS_MIN} and ${WINDOW_SECONDS_MAX}`,
    };
  }
  if (isCatchAll(endpointPattern)) {
    if (values.exempt) {
      return { ok: false, reason: 'The catch-all limit cannot be exempt' };
    }
    if (values.maxRequests < values.windowSeconds * CATCH_ALL_MIN_PER_SECOND) {
      return {
        ok: false,
        reason: 'The catch-all limit must allow at least 1 request per second',
      };
    }
  }
  return { ok: true, values };
}

export function sameRateLimit(a: RateLimitValues, b: RateLimitValues): boolean {
  return (
    a.maxRequests === b.maxRequests &&
    a.windowSeconds === b.windowSeconds &&
    a.exempt === b.exempt
  );
}
