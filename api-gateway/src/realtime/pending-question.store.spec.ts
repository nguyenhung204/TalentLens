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
      'interview:question-delivered:session-1:question-a',
      expect.stringContaining('"status":"published"'),
      expect.any(String),
      'question-a',
    );
  });

  it('rejects a different question while an earlier question is unacknowledged', async () => {
    redis.eval.mockResolvedValue('conflict');

    await expect(
      store.cache('session-1', { ...question, questionId: 'question-b' }),
    ).rejects.toThrow('Cannot replace unacknowledged question');
  });

  it('only clears the local pending item when Redis atomically acknowledges it', async () => {
    redis.eval.mockResolvedValueOnce('created').mockResolvedValueOnce(1);
    await store.cache('session-1', question);

    await expect(store.acknowledge('session-1', 'question-a')).resolves.toBe(
      true,
    );
    expect(store.peek('session-1')).toBeUndefined();
  });
});
