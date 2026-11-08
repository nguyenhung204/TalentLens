import type { RateLimitConfig } from '../../rate-limit';
import { isCatchAll, type RateLimitValues } from '../domain/rate-limit-rules';

/** One rate limit row as the admin console sees it (E17/E18). */
export interface RateLimitItem {
  id: string;
  endpointPattern: string;
  httpMethod: string | null;
  maxRequests: number;
  windowSeconds: number;
  exempt: boolean;
  isCatchAll: boolean;
}

export function toRateLimitItem(row: RateLimitConfig): RateLimitItem {
  return {
    id: row.id,
    endpointPattern: row.endpoint_pattern,
    httpMethod: row.http_method ?? null,
    maxRequests: Number(row.max_requests),
    windowSeconds: Number(row.window_seconds),
    exempt: row.exempt === true,
    isCatchAll: isCatchAll(row.endpoint_pattern),
  };
}

export function limitValues(item: RateLimitItem): RateLimitValues {
  return {
    maxRequests: item.maxRequests,
    windowSeconds: item.windowSeconds,
    exempt: item.exempt,
  };
}
