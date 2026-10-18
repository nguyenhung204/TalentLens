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
  private readonly sets = new Map<string, Set<string>>();

  /** Command call log, used to assert TTLs are actually passed to Redis. */
  readonly calls: { command: string; args: unknown[] }[] = [];

  /** `SET key value EX ttl [GET]` — with GET, resolves the previous value. */
  set(
    key: string,
    value: string,
    mode: 'EX',
    ttlSeconds: number,
    get?: 'GET',
  ): Promise<'OK' | string | null> {
    const args: unknown[] = [key, value, mode, ttlSeconds];
    if (get) args.push(get);
    this.calls.push({ command: 'set', args });
    const previous = this.read(key);
    this.store.set(key, {
      value,
      expiresAtMs: Date.now() + ttlSeconds * 1000,
    });
    return Promise.resolve(get ? previous : 'OK');
  }

  getdel(key: string): Promise<string | null> {
    this.calls.push({ command: 'getdel', args: [key] });
    const value = this.read(key);
    this.store.delete(key);
    return Promise.resolve(value);
  }

  get(key: string): Promise<string | null> {
    this.calls.push({ command: 'get', args: [key] });
    return Promise.resolve(this.read(key));
  }

  del(...keys: string[]): Promise<number> {
    this.calls.push({ command: 'del', args: keys });
    return Promise.resolve(
      keys.reduce(
        (count, key) =>
          count + Number(this.store.delete(key) || this.sets.delete(key)),
        0,
      ),
    );
  }

  sadd(key: string, value: string): Promise<number> {
    this.calls.push({ command: 'sadd', args: [key, value] });
    const members = this.sets.get(key) ?? new Set<string>();
    const before = members.size;
    members.add(value);
    this.sets.set(key, members);
    return Promise.resolve(Number(members.size !== before));
  }

  srem(key: string, value: string): Promise<number> {
    this.calls.push({ command: 'srem', args: [key, value] });
    return Promise.resolve(Number(this.sets.get(key)?.delete(value) ?? false));
  }

  smembers(key: string): Promise<string[]> {
    this.calls.push({ command: 'smembers', args: [key] });
    return Promise.resolve([...(this.sets.get(key) ?? [])]);
  }

  expire(key: string, ttlSeconds: number): Promise<number> {
    this.calls.push({ command: 'expire', args: [key, ttlSeconds] });
    return Promise.resolve(Number(this.store.has(key) || this.sets.has(key)));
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
    this.sets.clear();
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
