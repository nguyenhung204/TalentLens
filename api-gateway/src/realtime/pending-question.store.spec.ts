import { PendingQuestionStore } from './pending-question.store';

describe('PendingQuestionStore', () => {
  const redis = {
    eval: jest.fn(),
    get: jest.fn(),
    del: jest.fn(),
  };
  let store: PendingQuestionStore;

  beforeEach(() => {
    jest.resetAllMocks();
    store = new PendingQuestionStore(redis as any);
  });

  const question = {
    questionId: 'question-a',
    turnId: 'session-1:T1',
    questionText: 'Tell me about your experience.',
    voiceId: 'en',
  };

  it('creates durable pending state before a WebSocket delivery', async () => {
    redis.eval.mockResolvedValue('created');

    await expect(store.cache('session-1', question)).resolves.toBe('created');
    expect(redis.eval).toHaveBeenCalledWith(
      expect.stringContaining("redis.call('set', KEYS[1]"),
      2,
      'interview:pending-question:session-1',
      'interview:turn-delivered:session-1:session-1:T1',
      expect.stringContaining('"status":"published"'),
      expect.any(String),
      'session-1:T1',
    );
  });

  it('atomically updates when a newer turn arrives while an earlier question is unacknowledged', async () => {
    redis.eval.mockResolvedValue('replaced');

    await expect(
      store.cache('session-1', {
        ...question,
        questionId: 'question-b',
        turnId: 'session-1:T2',
      }),
    ).resolves.toBe('created');
    expect(store.peek('session-1')?.turnId).toBe('session-1:T2');
  });

  it('only clears the local pending item when Redis atomically acknowledges it', async () => {
    redis.eval.mockResolvedValueOnce('created').mockResolvedValueOnce(1);
    await store.cache('session-1', question);

    await expect(store.acknowledge('session-1', 'session-1:T1')).resolves.toBe(
      true,
    );
    expect(store.peek('session-1')).toBeUndefined();
  });
});
