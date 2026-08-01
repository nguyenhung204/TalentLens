import { ServiceUnavailableException } from '@nestjs/common';
import pLimit from 'p-limit';
import { runWithPdfQueueTimeout } from './pdf-queue';

describe('runWithPdfQueueTimeout', () => {
  it('rejects while waiting for a busy queue, before work starts', async () => {
    const limit = pLimit(1);
    let startedWork = false;

    // Occupy the only slot.
    const hold = limit(
      () =>
        new Promise<void>((resolve) => {
          setTimeout(resolve, 200);
        }),
    );

    const queued = runWithPdfQueueTimeout(
      50,
      async () => {
        startedWork = true;
        return 'ok';
      },
      limit,
    );

    await expect(queued).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(startedWork).toBe(false);
    await hold;
  });

  it('runs work when a slot is available within the wait window', async () => {
    const limit = pLimit(2);
    const result = await runWithPdfQueueTimeout(
      5_000,
      async () => 'done',
      limit,
    );
    expect(result).toBe('done');
  });
});
