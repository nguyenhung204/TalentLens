import {
  DependencyCheckerService,
  PROBE_TIMEOUT_MS,
} from './dependency-checker.service';

function build(overrides: {
  ping?: () => Promise<unknown>;
  redisPing?: () => Promise<unknown>;
  checkReady?: (name: string) => Promise<unknown>;
}) {
  const db = { ping: jest.fn(overrides.ping ?? (() => Promise.resolve())) };
  const redis = {
    ping: jest.fn(overrides.redisPing ?? (() => Promise.resolve('PONG'))),
  };
  const grpc = {
    checkReady: jest.fn(overrides.checkReady ?? (() => Promise.resolve())),
  };
  const config = { get: jest.fn() };
  return new DependencyCheckerService(
    db as never,
    redis as never,
    grpc as never,
    config as never,
  );
}

describe('DependencyCheckerService probes (E8)', () => {
  afterEach(() => jest.useRealTimers());

  it('reports latencyMs >= 0 for an up dependency', async () => {
    const checker = build({});
    const result = await checker.checkOne('postgres');
    expect(result.status).toBe('up');
    expect(result.latencyMs).toBeGreaterThanOrEqual(0);
  });

  it('reports the error and latency of a failing probe', async () => {
    const checker = build({
      redisPing: () => Promise.reject(new Error('ECONNREFUSED')),
    });
    const result = await checker.checkOne('redis');
    expect(result).toMatchObject({ status: 'down', error: 'ECONNREFUSED' });
    expect(result.latencyMs).toBeGreaterThanOrEqual(0);
  });

  it('a hung probe is down with error "timeout" after 2 s (AC2.5)', async () => {
    jest.useFakeTimers();
    const checker = build({ checkReady: () => new Promise(() => undefined) });
    const pending = checker.checkOne('ai');
    await jest.advanceTimersByTimeAsync(PROBE_TIMEOUT_MS);
    await expect(pending).resolves.toEqual({
      status: 'down',
      error: 'timeout',
      latencyMs: PROBE_TIMEOUT_MS,
    });
  });

  it('check() returns within the timeout even when one dependency hangs', async () => {
    jest.useFakeTimers();
    const checker = build({ ping: () => new Promise(() => undefined) });
    // Kafka would really dial a broker; stub the private kafka probe.
    (checker as unknown as { checkKafka: () => Promise<void> }).checkKafka =
      () => Promise.resolve();
    const pending = checker.check();
    await jest.advanceTimersByTimeAsync(PROBE_TIMEOUT_MS);
    const result = await pending;
    expect(result.postgres).toMatchObject({ status: 'down', error: 'timeout' });
    expect(result.redis.status).toBe('up');
    expect(result.kafka.status).toBe('up');
  });
});
