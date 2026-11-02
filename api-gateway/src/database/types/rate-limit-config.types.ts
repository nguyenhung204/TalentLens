export interface RateLimitConfig {
  id: string;
  endpoint_pattern: string;
  max_requests: number;
  window_seconds: number;
  /** Upper-case HTTP method this row applies to; null/undefined = any method. */
  http_method?: string | null;
  /** When true the row is an allowlist entry: matching requests are never throttled. */
  exempt?: boolean;
}
