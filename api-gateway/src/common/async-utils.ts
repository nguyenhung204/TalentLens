import type { Logger } from '@nestjs/common';

/** Raised by {@link withTimeout} when the wrapped promise misses its deadline. */
export class TimeoutError extends Error {
  constructor(label: string, timeoutMs: number) {
    super(`${label} timed out after ${timeoutMs}ms`);
    this.name = 'TimeoutError';
  }
}

/**
 * Race a promise against a wall-clock deadline.
 *
 * The underlying operation is NOT cancelled (most client libraries cannot be);
 * callers that may leave work running in the background must guard against
 * piling up abandoned operations themselves.
 */
export function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  label = 'operation',
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new TimeoutError(label, timeoutMs)),
      timeoutMs,
    );
    timer.unref?.();
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

/**
 * Fire-and-forget helper for timers and best-effort wakeups. Rejections are
 * logged instead of escaping as unhandled rejections (fatal on Node >= 15).
 */
export function runDetached(
  logger: Pick<Logger, 'error'>,
  label: string,
  task: () => Promise<unknown>,
): void {
  try {
    task().catch((error: unknown) => {
      logger.error(
        `${label} failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    });
  } catch (error) {
    logger.error(
      `${label} failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
