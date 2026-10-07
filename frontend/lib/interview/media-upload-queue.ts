import type { MediaSpillStore } from './media-spill-store';

/**
 * Bounded-concurrency upload queue for proctoring media chunks.
 *
 * - At most `concurrency` uploads in flight (default 2) so camera/screen
 *   uploads cannot saturate the uplink the live interview audio needs.
 * - Backlog held in memory is capped by bytes. Above the cap, chunks are
 *   parked in IndexedDB (spill store) and read back when their turn comes.
 * - Only if there is no spill store (or it fails) AND the hard cap is
 *   exceeded is a chunk dropped — reported via `onDrop` so the room can warn.
 * - Failed chunks are kept (memory or disk) for `retryFailed()`; they are also
 *   retried automatically, a bounded number of times, once uploads succeed
 *   again (network came back).
 */

export const MEDIA_QUEUE_CONCURRENCY = 2;
export const MEDIA_QUEUE_MAX_MEMORY_BYTES = 60 * 1024 * 1024;
export const MEDIA_QUEUE_HARD_MEMORY_BYTES = 120 * 1024 * 1024;
const MAX_AUTO_RETRIES = 2;

type ItemState = 'pending' | 'uploading' | 'failed' | 'done' | 'dropped';

interface QueueItem<M> {
  key: string;
  meta: M;
  size: number;
  /** In-memory bytes; null once safely parked in the spill store. */
  blob: Blob | null;
  spilled: boolean;
  spilling: boolean;
  state: ItemState;
  autoRetries: number;
}

export interface MediaUploadQueueOptions<M> {
  upload: (blob: Blob, meta: M) => Promise<boolean>;
  spill?: MediaSpillStore | null;
  concurrency?: number;
  maxMemoryBytes?: number;
  hardMemoryBytes?: number;
  onDrop?: (meta: M, reason: 'memory' | 'spill_missing') => void;
}

export class MediaUploadQueue<M> {
  private readonly pending: QueueItem<M>[] = [];
  private readonly failed = new Map<string, QueueItem<M>>();
  private active = 0;
  private memory = 0;
  private idleWaiters: Array<() => void> = [];
  private readonly concurrency: number;
  private readonly maxMemory: number;
  private readonly hardMemory: number;

  constructor(private readonly options: MediaUploadQueueOptions<M>) {
    this.concurrency = Math.max(1, options.concurrency ?? MEDIA_QUEUE_CONCURRENCY);
    this.maxMemory = options.maxMemoryBytes ?? MEDIA_QUEUE_MAX_MEMORY_BYTES;
    this.hardMemory = Math.max(
      this.maxMemory,
      options.hardMemoryBytes ?? MEDIA_QUEUE_HARD_MEMORY_BYTES,
    );
  }

  /** Bytes of chunk data currently held in the JS heap. */
  get memoryBytes(): number {
    return this.memory;
  }

  get failedCount(): number {
    return this.failed.size;
  }

  get inFlight(): number {
    return this.active;
  }

  get queued(): number {
    return this.pending.length;
  }

  enqueue(key: string, meta: M, blob: Blob): void {
    const item: QueueItem<M> = {
      key,
      meta,
      size: blob.size,
      blob,
      spilled: false,
      spilling: false,
      state: 'pending',
      autoRetries: 0,
    };
    this.memory += item.size;
    this.pending.push(item);
    this.relieveMemory(item);
    this.pump();
  }

  /** Re-queue every failed chunk (e.g. before finalizing the manifest). */
  retryFailed(): void {
    for (const item of this.failed.values()) {
      item.state = 'pending';
      this.pending.push(item);
    }
    this.failed.clear();
    this.pump();
  }

  /** Resolves once nothing is queued or uploading. */
  drain(): Promise<void> {
    if (this.pending.length === 0 && this.active === 0) return Promise.resolve();
    return new Promise((resolve) => this.idleWaiters.push(resolve));
  }

  private pump(): void {
    while (this.active < this.concurrency && this.pending.length > 0) {
      const item = this.pending.shift()!;
      this.active += 1;
      void this.process(item);
    }
    this.notifyIdle();
  }

  private notifyIdle(): void {
    if (this.pending.length > 0 || this.active > 0) return;
    const waiters = this.idleWaiters;
    this.idleWaiters = [];
    waiters.forEach((resolve) => resolve());
  }

  private releaseMemory(item: QueueItem<M>): void {
    if (!item.blob) return;
    item.blob = null;
    this.memory -= item.size;
  }

  private drop(item: QueueItem<M>, reason: 'memory' | 'spill_missing'): void {
    item.state = 'dropped';
    this.releaseMemory(item);
    const index = this.pending.indexOf(item);
    if (index >= 0) this.pending.splice(index, 1);
    this.failed.delete(item.key);
    console.error('[media-upload] dropping interview media chunk', {
      key: item.key,
      reason,
    });
    this.options.onDrop?.(item.meta, reason);
  }

  /** Keep the heap under budget: park this chunk on disk if over the cap. */
  private relieveMemory(item: QueueItem<M>): void {
    if (this.memory <= this.maxMemory || !item.blob || item.spilled || item.spilling) {
      return;
    }
    const spill = this.options.spill;
    if (!spill) {
      if (this.memory > this.hardMemory && item.state !== 'uploading') {
        this.drop(item, 'memory');
      }
      return;
    }
    item.spilling = true;
    const blob = item.blob;
    spill
      .put(item.key, blob)
      .then(() => {
        item.spilling = false;
        if (item.state === 'done' || item.state === 'dropped') {
          void spill.delete(item.key).catch(() => undefined);
          return;
        }
        item.spilled = true;
        // An in-flight upload still needs its bytes; release after it settles.
        if (item.state !== 'uploading') this.releaseMemory(item);
      })
      .catch(() => {
        item.spilling = false;
        if (
          this.memory > this.hardMemory &&
          item.state !== 'uploading' &&
          item.state !== 'done'
        ) {
          this.drop(item, 'memory');
        }
      });
  }

  private async process(item: QueueItem<M>): Promise<void> {
    item.state = 'uploading';
    try {
      let blob = item.blob;
      if (!blob && item.spilled && this.options.spill) {
        blob = await this.options.spill.get(item.key).catch(() => null);
      }
      if (!blob) {
        this.drop(item, 'spill_missing');
        return;
      }

      let ok = false;
      try {
        ok = await this.options.upload(blob, item.meta);
      } catch {
        ok = false;
      }

      if (ok) {
        item.state = 'done';
        this.releaseMemory(item);
        if (item.spilled) {
          void this.options.spill?.delete(item.key).catch(() => undefined);
        }
        this.retryFailedAfterRecovery();
        return;
      }

      item.state = 'failed';
      this.failed.set(item.key, item);
      if (item.spilled) {
        this.releaseMemory(item);
      } else {
        this.relieveMemory(item);
      }
    } finally {
      this.active -= 1;
      this.pump();
    }
  }

  /** A success means the network is back: give failed chunks another go. */
  private retryFailedAfterRecovery(): void {
    if (this.failed.size === 0) return;
    for (const item of [...this.failed.values()]) {
      if (item.autoRetries >= MAX_AUTO_RETRIES) continue;
      item.autoRetries += 1;
      item.state = 'pending';
      this.failed.delete(item.key);
      this.pending.push(item);
    }
  }
}
