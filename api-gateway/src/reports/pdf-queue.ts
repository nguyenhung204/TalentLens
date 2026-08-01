import { ServiceUnavailableException } from '@nestjs/common';
import pLimit from 'p-limit';

type LimitFn = ReturnType<typeof pLimit>;

/**
 * Race p-limit acquisition against a wall-clock queue wait.
 * Timeout is checked while waiting for a slot, not only after acquiring one.
 */
export async function runWithPdfQueueTimeout<T>(
  queueWaitMs: number,
  work: () => Promise<T>,
  limit: LimitFn,
): Promise<T> {
  const started = Date.now();
  let timedOut = false;

  const resultPromise = limit(async () => {
    if (timedOut || Date.now() - started > queueWaitMs) {
      throw new ServiceUnavailableException(
        'PDF export queue busy — try again shortly',
      );
    }
    return work();
  });

  // Avoid unhandled rejection when timeout wins the race first.
  void resultPromise.catch(() => undefined);

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      resultPromise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          timedOut = true;
          reject(
            new ServiceUnavailableException(
              'PDF export queue busy — try again shortly',
            ),
          );
        }, queueWaitMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
