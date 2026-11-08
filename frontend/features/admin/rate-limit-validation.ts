/**
 * Client-side copy of the server bounds for rate limit edits
 * (api-gateway `admin-config/domain/rate-limit-rules.ts`). Pure.
 */
export const MAX_REQUESTS_MIN = 1;
export const MAX_REQUESTS_MAX = 100_000;
export const WINDOW_SECONDS_MIN = 1;
export const WINDOW_SECONDS_MAX = 86_400;

export interface RateLimitDraft {
  maxRequests: number;
  windowSeconds: number;
  exempt: boolean;
}

/** Problem with a draft, as an `adminConsole.rateLimits.invalid.*` key suffix. */
export type RateLimitProblem = 'maxRequests' | 'windowSeconds' | 'catchAllSlow' | 'catchAllExempt';

function intIn(value: number, min: number, max: number): boolean {
  return Number.isInteger(value) && value >= min && value <= max;
}

export function validateRateLimit(draft: RateLimitDraft, isCatchAll: boolean): RateLimitProblem | null {
  if (!intIn(draft.maxRequests, MAX_REQUESTS_MIN, MAX_REQUESTS_MAX)) return 'maxRequests';
  if (!intIn(draft.windowSeconds, WINDOW_SECONDS_MIN, WINDOW_SECONDS_MAX)) return 'windowSeconds';
  if (isCatchAll && draft.exempt) return 'catchAllExempt';
  if (isCatchAll && draft.maxRequests < draft.windowSeconds) return 'catchAllSlow';
  return null;
}

/** Average requests per minute, or null when the window is not a positive number. */
export function perMinute(maxRequests: number, windowSeconds: number): number | null {
  if (!Number.isFinite(maxRequests) || !Number.isFinite(windowSeconds) || windowSeconds <= 0) return null;
  const value = (maxRequests * 60) / windowSeconds;
  return Number.isFinite(value) ? Math.round(value * 10) / 10 : null;
}
