import { RedisProposalQuota } from './redis-proposal-quota';

const USER = 'user-1';
const CAMPAIGN = 'campaign-1';
const KEY = `ai_question_proposals:${USER}:${CAMPAIGN}`;

function redisMock(opts: { get?: unknown; exec?: unknown } = {}) {
  const pipeline = {
    incr: jest.fn().mockReturnThis(),
    expire: jest.fn().mockReturnThis(),
    exec: jest.fn().mockResolvedValue(opts.exec ?? [[null, 1]]),
  };
  return {
    get: jest.fn().mockResolvedValue(opts.get ?? null),
    pipeline: jest.fn().mockReturnValue(pipeline),
    _pipeline: pipeline,
  };
}

describe('RedisProposalQuota', () => {
  it('without Redis: used() = 0 and increment() = 1', async () => {
    const quota = new RedisProposalQuota();
    await expect(quota.used(USER, CAMPAIGN)).resolves.toBe(0);
    await expect(quota.increment(USER, CAMPAIGN)).resolves.toBe(1);
  });

  it('used() reads the ai_question_proposals:<user>:<campaign> key', async () => {
    const redis = redisMock({ get: '2' });
    const quota = new RedisProposalQuota(redis as never);
    await expect(quota.used(USER, CAMPAIGN)).resolves.toBe(2);
    expect(redis.get).toHaveBeenCalledWith(KEY);
  });

  it('used() is 0 for a missing key and on Redis errors', async () => {
    const quota = new RedisProposalQuota(redisMock() as never);
    await expect(quota.used(USER, CAMPAIGN)).resolves.toBe(0);
    const broken = { get: jest.fn().mockRejectedValue(new Error('down')) };
    await expect(
      new RedisProposalQuota(broken as never).used(USER, CAMPAIGN),
    ).resolves.toBe(0);
  });

  it('increment() does INCR + EXPIRE 86400 in one pipeline and returns the new count', async () => {
    const redis = redisMock({
      exec: [
        [null, 3],
        [null, 1],
      ],
    });
    const quota = new RedisProposalQuota(redis as never);
    await expect(quota.increment(USER, CAMPAIGN)).resolves.toBe(3);
    expect(redis._pipeline.incr).toHaveBeenCalledWith(KEY);
    expect(redis._pipeline.expire).toHaveBeenCalledWith(KEY, 86400);
    expect(redis._pipeline.exec).toHaveBeenCalledTimes(1);
  });

  it('increment() falls back to 1 when the pipeline fails or returns nothing', async () => {
    const empty = redisMock({ exec: null });
    await expect(
      new RedisProposalQuota(empty as never).increment(USER, CAMPAIGN),
    ).resolves.toBe(1);
    const broken = {
      pipeline: jest.fn(() => {
        throw new Error('down');
      }),
    };
    await expect(
      new RedisProposalQuota(broken as never).increment(USER, CAMPAIGN),
    ).resolves.toBe(1);
  });
});
