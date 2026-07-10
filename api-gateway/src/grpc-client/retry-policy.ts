/**
 * Retry policy for gRPC calls with exponential backoff.
 *
 * - Retries up to 3 times on transient gRPC status codes
 * - Exponential backoff: base delay doubles each attempt
 * - Transient codes: UNAVAILABLE (14), DEADLINE_EXCEEDED (4), RESOURCE_EXHAUSTED (8)
 */

import { status as GrpcStatus } from '@grpc/grpc-js';

export interface RetryOptions {
  /** Maximum number of retry attempts (default: 3) */
  maxRetries: number;
  /** Initial backoff delay in ms (default: 100) */
  initialDelayMs: number;
  /** Maximum backoff delay in ms (default: 5000) */
  maxDelayMs: number;
  /** Jitter factor 0-1 to randomize backoff (default: 0.1) */
  jitterFactor: number;
}

const DEFAULT_RETRY_OPTIONS: RetryOptions = {
  maxRetries: 3,
  initialDelayMs: 100,
  maxDelayMs: 5_000,
  jitterFactor: 0.1,
};

/** gRPC status codes that are considered transient and retryable */
export const TRANSIENT_STATUS_CODES: Set<number> = new Set([
  GrpcStatus.UNAVAILABLE, // 14
  GrpcStatus.DEADLINE_EXCEEDED, // 4
  GrpcStatus.RESOURCE_EXHAUSTED, // 8
]);

/**
 * Determines if a gRPC error is transient and eligible for retry.
 */
export function isTransientError(errorCode: number): boolean {
  return TRANSIENT_STATUS_CODES.has(errorCode);
}

/**
 * Calculates the delay for a given retry attempt using exponential backoff with jitter.
 *
 * @param attempt - Zero-based attempt number (0 = first retry)
 * @param options - Retry configuration options
 * @returns Delay in milliseconds before the next retry
 */
export function calculateBackoffDelay(
  attempt: number,
  options: RetryOptions = DEFAULT_RETRY_OPTIONS,
): number {
  const exponentialDelay = options.initialDelayMs * Math.pow(2, attempt);
  const clampedDelay = Math.min(exponentialDelay, options.maxDelayMs);

  // Add jitter: randomize ±jitterFactor of the delay
  const jitter = clampedDelay * options.jitterFactor * (Math.random() * 2 - 1);
  return Math.max(0, Math.round(clampedDelay + jitter));
}

/**
 * Creates a retry options object with overrides applied.
 */
export function createRetryOptions(
  overrides: Partial<RetryOptions> = {},
): RetryOptions {
  return { ...DEFAULT_RETRY_OPTIONS, ...overrides };
}

/**
 * Sleeps for the specified duration.
 */
export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
