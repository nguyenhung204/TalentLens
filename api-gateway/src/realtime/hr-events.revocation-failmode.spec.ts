import { Logger } from '@nestjs/common';
import { HrEventsGateway } from './hr-events.gateway';
import {
  REVOKED_AT_KEY_PREFIX,
  TokenRevocationService,
} from '../auth/token-revocation.service';

/**
 * Tester (job 005, round 2): the HR socket middleware wired to the REAL
 * TokenRevocationService (only Redis is faked). The builder's gateway spec
 * mocks `isRevoked` rejecting, a path the real service never takes: a Redis
 * read error is swallowed there and answered "not revoked" (spec fail-open).
 */
const USER = '33333333-3333-4333-8333-333333333333';
const REDIS_NOW_MS = 1_800_000_000_000;

function setup(iatMs: number) {
  const store = new Map<string, string>();
  const clock = { now: REDIS_NOW_MS };
  const redis = {
    get: jest.fn((key: string) => Promise.resolve(store.get(key) ?? null)),
    set: jest.fn((key: string, value: string) => {
      store.set(key, value);
      return Promise.resolve('OK');
    }),
    time: jest.fn(() =>
      Promise.resolve([
        String(Math.floor(clock.now / 1000)),
        String((clock.now % 1000) * 1000),
      ]),
    ),
    // Same contract as RELEASE_SKEW_SCRIPT: TIME read inside the script
    // (job 006), lower only when later.
    eval: jest.fn((_s: string, _n: number, key: string) => {
      const v = store.get(key);
      if (v !== undefined && Number(v) > clock.now) {
        store.set(key, String(clock.now));
      }
      return Promise.resolve(v ?? null);
    }),
  };
  const revocation = new TokenRevocationService(
    redis as never,
    { accessTtlSeconds: 900 } as never,
    { revokeAll: jest.fn().mockResolvedValue(undefined) } as never,
  );
  jest
    .spyOn(
      revocation as unknown as { wait: (ms: number) => Promise<void> },
      'wait',
    )
    .mockResolvedValue(undefined);
  const jwt = {
    verify: jest.fn(() => ({
      sub: USER,
      email: 'r@corp.vn',
      roles: ['recruiter'],
      iat: Math.floor(iatMs / 1000),
      iat_ms: iatMs,
    })),
  };
  const gateway = new HrEventsGateway(
    jwt as never,
    { canAccessCampaign: jest.fn().mockResolvedValue(true) } as never,
    revocation,
  );
  const client = {
    id: 'sock-1',
    data: {} as Record<string, unknown>,
    handshake: { headers: {}, auth: { token: 't' } },
    join: jest.fn(),
    emit: jest.fn(),
    disconnect: jest.fn(),
  };
  return { gateway, client, redis, revocation, store, clock };
}

async function connect(gateway: HrEventsGateway, client: unknown) {
  let middleware!: (s: unknown, next: (err?: unknown) => void) => void;
  gateway.afterInit({ use: (fn: never) => (middleware = fn) } as never);
  const nextArgs: unknown[][] = [];
  await new Promise<void>((resolve) =>
    middleware(client, (...args: unknown[]) => {
      nextArgs.push(args);
      resolve();
    }),
  );
  gateway.handleConnection(client as never);
  return nextArgs;
}

describe('HR socket handshake x real revocation service (tester, round 2)', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it('Redis GET down: fail-open like HTTP (spec), next() once without error, socket joins', async () => {
    const { gateway, client, redis } = setup(REDIS_NOW_MS - 1_000);
    redis.get.mockRejectedValueOnce(new Error('ECONNREFUSED'));
    const nextArgs = await connect(gateway, client);
    expect(nextArgs).toEqual([[]]);
    expect(client.join).toHaveBeenCalledWith(`user:${USER}`);
    expect(client.disconnect).not.toHaveBeenCalled();
  });

  it('lock -> socket with a token signed before the lock is rejected', async () => {
    const { gateway, client, revocation } = setup(REDIS_NOW_MS - 1);
    await revocation.revoke(USER, { lock: true });
    await connect(gateway, client);
    expect(client.emit).toHaveBeenCalledWith('hr:error', {
      message: 'Session revoked',
    });
    expect(client.join).not.toHaveBeenCalled();
  });

  it('lock then unlock 1 s later: pre-lock token still rejected, post-unlock token accepted', async () => {
    const pre = setup(REDIS_NOW_MS - 1);
    await pre.revocation.revoke(USER, { lock: true });
    pre.clock.now += 1_000;
    await pre.revocation.releaseLockSkew(USER);
    expect(pre.store.get(`${REVOKED_AT_KEY_PREFIX}${USER}`)).toBe(
      String(REDIS_NOW_MS + 1_000),
    );
    await connect(pre.gateway, pre.client);
    expect(pre.client.join).not.toHaveBeenCalled();

    const post = setup(REDIS_NOW_MS + 1_001);
    post.store.set(
      `${REVOKED_AT_KEY_PREFIX}${USER}`,
      String(REDIS_NOW_MS + 1_000),
    );
    await connect(post.gateway, post.client);
    expect(post.client.join).toHaveBeenCalledWith(`user:${USER}`);
  });

  it('a token signed exactly at the released marker is still rejected (cutoff is <=)', async () => {
    const { gateway, client, store } = setup(REDIS_NOW_MS + 1_000);
    store.set(`${REVOKED_AT_KEY_PREFIX}${USER}`, String(REDIS_NOW_MS + 1_000));
    await connect(gateway, client);
    expect(client.join).not.toHaveBeenCalled();
  });

  it('garbage marker value in Redis does not lock everybody out', async () => {
    const { gateway, client, store } = setup(REDIS_NOW_MS);
    store.set(`${REVOKED_AT_KEY_PREFIX}${USER}`, 'not-a-number');
    await connect(gateway, client);
    expect(client.join).toHaveBeenCalledWith(`user:${USER}`);
  });
});
