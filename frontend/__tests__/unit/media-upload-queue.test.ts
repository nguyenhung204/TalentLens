import { describe, expect, it, vi } from 'vitest';
import { MediaUploadQueue } from '@/lib/interview/media-upload-queue';
import type { MediaSpillStore } from '@/lib/interview/media-spill-store';

function blobOf(bytes: number): Blob {
  return new Blob([new Uint8Array(bytes)]);
}

function deferred() {
  let resolve!: (ok: boolean) => void;
  const promise = new Promise<boolean>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

function memorySpill(): MediaSpillStore & { map: Map<string, Blob> } {
  const map = new Map<string, Blob>();
  return {
    map,
    put: async (key, blob) => {
      map.set(key, blob);
    },
    get: async (key) => map.get(key) ?? null,
    delete: async (key) => {
      map.delete(key);
    },
  };
}

const tick = () => new Promise((r) => setTimeout(r, 0));

describe('MediaUploadQueue', () => {
  it('runs at most `concurrency` uploads at once and drains in FIFO order', async () => {
    const calls: number[] = [];
    const pending: Array<ReturnType<typeof deferred>> = [];
    const queue = new MediaUploadQueue<number>({
      concurrency: 2,
      upload: (_blob, meta) => {
        calls.push(meta);
        const d = deferred();
        pending.push(d);
        return d.promise;
      },
    });
    for (let i = 0; i < 5; i++) queue.enqueue(`k${i}`, i, blobOf(10));
    expect(queue.inFlight).toBe(2);
    expect(calls).toEqual([0, 1]);

    const drained = queue.drain();
    while (pending.length > 0) {
      pending.shift()!.resolve(true);
      await tick();
    }
    await drained;
    expect(calls).toEqual([0, 1, 2, 3, 4]);
    expect(queue.memoryBytes).toBe(0);
    expect(queue.failedCount).toBe(0);
  });

  it('spills to the spill store above the memory cap and reads it back for upload', async () => {
    const spill = memorySpill();
    const uploaded: number[] = [];
    const gate = deferred();
    const queue = new MediaUploadQueue<number>({
      concurrency: 1,
      maxMemoryBytes: 25,
      spill,
      upload: async (blob, meta) => {
        if (meta === 0) await gate.promise;
        uploaded.push(blob.size);
        return true;
      },
    });
    queue.enqueue('a', 0, blobOf(10));
    queue.enqueue('b', 1, blobOf(10));
    queue.enqueue('c', 2, blobOf(10)); // 30 > 25 → spilled
    await tick();
    expect(spill.map.has('c')).toBe(true);
    expect(queue.memoryBytes).toBe(20);

    gate.resolve(true);
    await queue.drain();
    expect(uploaded).toEqual([10, 10, 10]);
    expect(spill.map.size).toBe(0);
  });

  it('without a spill store only drops beyond the hard cap, and reports it', async () => {
    const onDrop = vi.fn();
    const gate = deferred();
    const queue = new MediaUploadQueue<number>({
      concurrency: 1,
      maxMemoryBytes: 10,
      hardMemoryBytes: 25,
      spill: null,
      onDrop,
      upload: () => gate.promise,
    });
    queue.enqueue('a', 0, blobOf(10));
    queue.enqueue('b', 1, blobOf(10)); // 20: over soft cap, kept
    expect(onDrop).not.toHaveBeenCalled();
    queue.enqueue('c', 2, blobOf(10)); // 30: over hard cap → dropped
    expect(onDrop).toHaveBeenCalledWith(2, 'memory');
    expect(queue.memoryBytes).toBe(20);
    gate.resolve(true);
    await queue.drain();
  });

  it('keeps failed chunks for retryFailed()', async () => {
    let fail = true;
    const queue = new MediaUploadQueue<number>({
      upload: async () => !fail,
    });
    queue.enqueue('a', 0, blobOf(10));
    await queue.drain();
    expect(queue.failedCount).toBe(1);
    expect(queue.memoryBytes).toBe(10);

    fail = false;
    queue.retryFailed();
    await queue.drain();
    expect(queue.failedCount).toBe(0);
    expect(queue.memoryBytes).toBe(0);
  });
});
