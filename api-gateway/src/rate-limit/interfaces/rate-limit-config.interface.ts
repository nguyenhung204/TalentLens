export interface RateLimitConfig {
  id: string;
  endpoint_pattern: string;
  max_requests: number;
  window_seconds: number;
}
