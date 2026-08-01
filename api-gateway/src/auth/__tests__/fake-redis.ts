import Redis from 'ioredis';

interface Entry {
  value: string;
  expiresAtMs: number;
}

/**
 * Minimal in-memory stand-in for the ioredis commands the auth code uses.
 * TTLs are evaluated against `Date.now()`, so jest fake timers work with it.
 */
export class FakeRedis {
  private readonly store = new Map<string, Entry>();

  /** Command call log, used to assert TTLs are actually passed to Redis. */
  readonly calls: { command: string; args: unknown[] }[] = [];

  set(
    key: string,
    value: string,
    mode: 'EX',
    ttlSeconds: number,
  ): Promise<'OK'> {
    this.calls.push({ command: 'set', args: [key, value, mode, ttlSeconds] });
    this.store.set(key, {
      value,
      expiresAtMs: Date.now() + ttlSeconds * 1000,
    });
    return Promise.resolve('OK');
  }

  getdel(key: string): Promise<string | null> {
    this.calls.push({ command: 'getdel', args: [key] });
    const value = this.read(key);
    this.store.delete(key);
    return Promise.resolve(value);
  }

  del(key: string): Promise<number> {
    this.calls.push({ command: 'del', args: [key] });
    return Promise.resolve(this.store.delete(key) ? 1 : 0);
  }

  /** Test helper: raw key lookup honouring TTL. */
  peek(key: string): string | null {
    return this.read(key);
  }

  get size(): number {
    return this.store.size;
  }

  keys(): string[] {
    return [...this.store.keys()];
  }

  clear(): void {
    this.store.clear();
    this.calls.length = 0;
  }

  private read(key: string): string | null {
    const entry = this.store.get(key);
    if (!entry) {
      return null;
    }
    if (entry.expiresAtMs <= Date.now()) {
      this.store.delete(key);
      return null;
    }
    return entry.value;
  }

  /** Cast helper so the fake can be injected where `Redis` is expected. */
  asRedis(): Redis {
    return this as unknown as Redis;
  }
}
