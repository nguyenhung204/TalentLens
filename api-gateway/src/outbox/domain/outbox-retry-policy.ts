/**
 * Pure retry/lease policy for the outbox relay: no framework or I/O imports,
 * so backoff and lease rules are unit-testable in isolation.
 */
export const MAX_RETRY_COUNT = 5;
export const MAX_RETRY_DELAY_MS = 5 * 60 * 1000;
export const DEFAULT_PUBLISH_TIMEOUT_MS = 10_000;
export const DEFAULT_LEASE_SECONDS = 120;

/** Event type that is never discarded: it repairs a failed workflow start. */
const RETAINED_EVENT_TYPE = 'session.created';

/** What to do with a leased event whose publish just failed. */
export type FailureDecision =
  | { kind: 'retain'; retryCount: number; delayMs: number }
  | { kind: 'dead_letter'; retryCount: number }
  | { kind: 'retry'; retryCount: number; delayMs: number };

export function decideFailure(
  eventType: string,
  currentRetryCount: number,
): FailureDecision {
  const retryCount = currentRetryCount + 1;
  const exhausted = retryCount >= MAX_RETRY_COUNT;
  if (exhausted && eventType === RETAINED_EVENT_TYPE) {
    // Keep the retry count capped and retry at the maximum bounded delay.
    return {
      kind: 'retain',
      retryCount: MAX_RETRY_COUNT - 1,
      delayMs: MAX_RETRY_DELAY_MS,
    };
  }
  if (exhausted) return { kind: 'dead_letter', retryCount };
  return {
    kind: 'retry',
    retryCount,
    delayMs: Math.min(MAX_RETRY_DELAY_MS, 2 ** retryCount * 1000),
  };
}

/** The lease must outlive a batch publish plus the one-by-one fallback. */
export function resolveLeaseSeconds(
  configuredSeconds: number,
  publishTimeoutMs: number,
): number {
  return Math.max(
    configuredSeconds || DEFAULT_LEASE_SECONDS,
    Math.ceil((publishTimeoutMs * 3) / 1000),
  );
}

interface ClaimOrderKeys {
  due_at: Date | string;
  created_at: Date | string;
}

/**
 * UPDATE ... RETURNING does not preserve the CTE order; restore it so
 * per-aggregate ordering survives into the Kafka batch.
 */
export function sortByClaimOrder<T extends ClaimOrderKeys>(rows: T[]): T[] {
  return [...rows].sort(
    (a, b) =>
      new Date(a.due_at).getTime() - new Date(b.due_at).getTime() ||
      new Date(a.created_at).getTime() - new Date(b.created_at).getTime(),
  );
}

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
