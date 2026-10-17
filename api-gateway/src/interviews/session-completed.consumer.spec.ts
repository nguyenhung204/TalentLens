import { SessionCompletedConsumer } from './session-completed.consumer';

describe('SessionCompletedConsumer', () => {
  function setup() {
    const completion = {
      handleSessionCompleted: jest.fn().mockResolvedValue(undefined),
    };
    const idempotency = {
      isAlreadyProcessed: jest.fn().mockResolvedValue(false),
      markAsProcessed: jest.fn().mockResolvedValue(undefined),
    };
    const deadLetters = { deadLetter: jest.fn().mockResolvedValue(undefined) };
    const consumer = new SessionCompletedConsumer(
      completion as any,
      { get: jest.fn() } as any,
      idempotency as any,
      deadLetters as any,
    );
    const handle = (value: string, key = 'session-1') =>
      (consumer as any).handleMessage({
        topic: 'session.completed',
        partition: 1,
        message: {
          key: Buffer.from(key),
          value: Buffer.from(value),
          offset: '42',
          headers: {},
        },
      }) as Promise<void>;
    return { completion, idempotency, deadLetters, handle };
  }

  const validEvent = JSON.stringify({
    event_id: 'workflow:session.completed:session-1',
    payload: { sessionId: 'session-1', overall_score: 7, scores: [] },
  });

  it('persists a valid event once and marks its event id processed', async () => {
    const { completion, idempotency, handle } = setup();

    await handle(validEvent);

    expect(completion.handleSessionCompleted).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: 'session-1', overall_score: 7 }),
    );
    expect(idempotency.markAsProcessed).toHaveBeenCalledWith(
      'workflow:session.completed:session-1',
      'session.completed',
    );
  });

  it('skips a duplicate delivery of the same event id (workflow retry)', async () => {
    const { completion, idempotency, handle } = setup();
    idempotency.isAlreadyProcessed.mockResolvedValue(true);

    await handle(validEvent);

    expect(idempotency.isAlreadyProcessed).toHaveBeenCalledWith(
      'workflow:session.completed:session-1',
    );
    expect(completion.handleSessionCompleted).not.toHaveBeenCalled();
  });

  it('dead-letters malformed JSON and commits instead of throwing', async () => {
    const { completion, idempotency, deadLetters, handle } = setup();

    await expect(handle('{"truncated', 'key-1')).resolves.toBeUndefined();

    expect(completion.handleSessionCompleted).not.toHaveBeenCalled();
    expect(deadLetters.deadLetter).toHaveBeenCalledWith(
      expect.objectContaining({
        topic: 'session.completed',
        partition: 1,
      }),
    );
    // The key is not a trusted event id when the body never decoded.
    expect(idempotency.markAsProcessed).not.toHaveBeenCalled();
  });

  it('dead-letters an event without sessionId', async () => {
    const { completion, deadLetters, handle } = setup();

    await handle(JSON.stringify({ event_id: 'evt-x', payload: {} }));

    expect(completion.handleSessionCompleted).not.toHaveBeenCalled();
    expect(deadLetters.deadLetter).toHaveBeenCalledWith(
      expect.objectContaining({
        reason: 'missing sessionId',
        eventId: 'evt-x',
      }),
    );
  });

  it('dead-letters permanent database errors', async () => {
    const { completion, deadLetters, idempotency, handle } = setup();
    completion.handleSessionCompleted.mockRejectedValue(
      Object.assign(new Error('invalid input syntax for type uuid'), {
        code: '22P02',
      }),
    );

    await handle(validEvent);

    expect(deadLetters.deadLetter).toHaveBeenCalledTimes(1);
    expect(idempotency.markAsProcessed).toHaveBeenCalledTimes(1);
  });

  it('rethrows transient errors without dead-lettering or marking', async () => {
    const { completion, deadLetters, idempotency, handle } = setup();
    completion.handleSessionCompleted.mockRejectedValue(
      Object.assign(new Error('terminating connection'), { code: '57P01' }),
    );

    await expect(handle(validEvent)).rejects.toThrow('terminating connection');

    expect(deadLetters.deadLetter).not.toHaveBeenCalled();
    expect(idempotency.markAsProcessed).not.toHaveBeenCalled();
  });
});
