import { KafkaDeadLetterService } from './kafka-dead-letter.service';
import {
  isTransientConsumerError,
  PermanentConsumerError,
} from './consumer-errors';

describe('KafkaDeadLetterService', () => {
  const message = {
    key: Buffer.from('session-1'),
    value: Buffer.from('{"bad"'),
    offset: '9',
    timestamp: '0',
    attributes: 0,
    headers: { traceparent: 'abc' },
  };

  function setup(producerSend?: jest.Mock) {
    const idempotent = {
      moveToDeadLetter: jest.fn().mockResolvedValue(undefined),
    };
    const producer = producerSend ? { send: producerSend } : undefined;
    const service = new KafkaDeadLetterService(
      idempotent as any,
      producer as any,
    );
    return { service, idempotent };
  }

  it('publishes the original message to <topic>.dlq with x-dlq headers', async () => {
    const send = jest.fn().mockResolvedValue([]);
    const { service, idempotent } = setup(send);

    await service.deadLetter({
      topic: 'session.completed',
      partition: 0,
      message,
      reason: 'Unexpected end of JSON input',
      eventId: 'evt-1',
    });

    expect(send).toHaveBeenCalledWith({
      topic: 'session.completed.dlq',
      messages: [
        {
          key: message.key,
          value: message.value,
          headers: {
            traceparent: 'abc',
            'x-dlq-reason': 'Unexpected end of JSON input',
            'x-dlq-source-topic': 'session.completed',
            'x-dlq-attempts': '1',
            'x-dlq-source-service': 'api-gateway',
          },
        },
      ],
    });
    expect(idempotent.moveToDeadLetter).not.toHaveBeenCalled();
  });

  it('falls back to event_dead_letters when the producer fails', async () => {
    const send = jest.fn().mockRejectedValue(new Error('broker down'));
    const { service, idempotent } = setup(send);

    await service.deadLetter({
      topic: 'workflow.step_failed',
      partition: 3,
      message,
      reason: 'bad',
    });

    expect(idempotent.moveToDeadLetter).toHaveBeenCalledWith({
      eventId: 'workflow.step_failed:3:9',
      topic: 'workflow.step_failed',
      payload: '{"bad"',
      errorMessage: 'bad',
      retryCount: 1,
    });
  });

  it('throws when both sinks fail so the offset is retried', async () => {
    const { service, idempotent } = setup();
    idempotent.moveToDeadLetter.mockRejectedValue(new Error('db down'));

    await expect(
      service.deadLetter({
        topic: 't',
        partition: 0,
        message,
        reason: 'bad',
      }),
    ).rejects.toThrow('db down');
  });
});

describe('isTransientConsumerError', () => {
  const grpcError = (code: number) =>
    Object.assign(new Error(`${code} grpc`), { code });

  it.each([
    [{ code: 'ECONNREFUSED' }, true],
    [{ code: '08006' }, true],
    [{ code: '40001' }, true],
    [{ code: '57P01' }, true],
    [{ retriable: true }, true],
    [{ name: 'MaxRetriesPerRequestError' }, true],
    [{ code: '22P02' }, false],
    [{ code: '23505' }, false],
    [new SyntaxError('Unexpected token'), false],
    [null, false],
  ])('%p -> %p', (error, expected) => {
    expect(isTransientConsumerError(error)).toBe(expected);
  });

  it.each([
    [
      'pg-pool connect timeout',
      new Error('timeout exceeded when trying to connect'),
    ],
    ['pg connection drop', new Error('Connection terminated unexpectedly')],
    ['ioredis closed connection', new Error('Connection is closed.')],
    ['gRPC DEADLINE_EXCEEDED', grpcError(4)],
    ['gRPC RESOURCE_EXHAUSTED', grpcError(8)],
    ['gRPC UNAVAILABLE', grpcError(14)],
    [
      'undici fetch failure',
      new TypeError('fetch failed', { cause: new Error('ECONNRESET') }),
    ],
  ])('retries unknown infrastructure failure: %s', (_label, error) => {
    expect(isTransientConsumerError(error)).toBe(true);
  });

  it.each([
    ['JSON decode', new SyntaxError('Unexpected token } in JSON')],
    [
      'missing payload field',
      new TypeError("Cannot read properties of undefined (reading 'id')"),
    ],
    [
      'validation library',
      Object.assign(new Error('invalid'), { name: 'ValidationError' }),
    ],
    [
      'pg invalid input',
      Object.assign(new Error('bad uuid'), { code: '22P02' }),
    ],
    ['pg unique violation', Object.assign(new Error('dup'), { code: '23505' })],
    ['explicit business poison', new PermanentConsumerError('turn mismatch')],
  ])('dead-letters known poison: %s', (_label, error) => {
    expect(isTransientConsumerError(error)).toBe(false);
  });
});
