import type { EachMessagePayload } from 'kafkajs';
import {
  DlqArchiverConsumer,
  decodeHeaders,
  isDeadLetterTopic,
  originServiceOf,
} from './dlq-archiver.consumer';

function payload(
  overrides: Partial<EachMessagePayload['message']> = {},
): EachMessagePayload {
  return {
    topic: 'session.completed.dlq',
    partition: 2,
    message: {
      key: Buffer.from('sess-1'),
      value: Buffer.from(
        JSON.stringify({
          event_id: 'evt-1',
          event_type: 'session.completed',
          payload: { sessionId: 'sess-1' },
        }),
      ),
      timestamp: '1760778000000',
      offset: '42',
      attributes: 0,
      size: 0,
      headers: {
        'x-dlq-reason': Buffer.from('missing field'),
        'x-dlq-source-topic': Buffer.from('session.completed'),
        'x-dlq-attempts': Buffer.from('5'),
        'x-dlq-source-partition': Buffer.from('0'),
      },
      ...overrides,
    },
    heartbeat: jest.fn(),
    pause: jest.fn(),
  } as unknown as EachMessagePayload;
}

describe('DlqArchiverConsumer', () => {
  function setup() {
    const deadLetters = {
      archiveKafkaRecord: jest.fn().mockResolvedValue(undefined),
    };
    const config = { get: jest.fn().mockReturnValue(undefined) };
    return {
      deadLetters,
      consumer: new DlqArchiverConsumer(deadLetters as never, config as never),
    };
  }

  it('archives a DLQ record idempotently keyed by dlq topic/partition/offset', async () => {
    const { deadLetters, consumer } = setup();
    await consumer.handleMessage(payload());

    const input = deadLetters.archiveKafkaRecord.mock.calls[0][0];
    expect(input.source).toBe('kafka.dlq');
    expect(input.eventId).toBe('session.completed.dlq:2:42');
    expect(input.topic).toBe('session.completed');
    expect(input.aggregateId).toBe('sess-1');
    expect(input.eventType).toBe('session.completed');
    // raw value kept as a JSON string so a replay republishes the exact bytes
    expect(JSON.parse(input.payloadJson)).toBe(
      payload().message.value!.toString(),
    );
    expect(input.errorMessage).toBe('missing field');
    expect(input.retryCount).toBe(5);
    expect(input.failedAtIso).toBe(new Date(1760778000000).toISOString());
    expect(input.originService).toBe('ai-service');
    expect(input.originalEventId).toBe('evt-1');
    expect(input.messageKey).toBe('sess-1');
    expect(JSON.parse(input.headersJson)).toMatchObject({
      'x-dlq-reason': 'missing field',
    });
  });

  it('re-archiving the same record issues the same key (no duplicate row)', async () => {
    const { deadLetters, consumer } = setup();
    await consumer.handleMessage(payload());
    await consumer.handleMessage(payload());
    expect(deadLetters.archiveKafkaRecord.mock.calls[0][0].eventId).toBe(
      deadLetters.archiveKafkaRecord.mock.calls[1][0].eventId,
    );
  });

  it('handles non-JSON values and missing headers', async () => {
    const { deadLetters, consumer } = setup();
    await consumer.handleMessage(
      payload({ value: Buffer.from('not json'), headers: {}, key: null }),
    );
    const input = deadLetters.archiveKafkaRecord.mock.calls[0][0];
    expect(input.topic).toBe('session.completed');
    expect(JSON.parse(input.payloadJson)).toBe('not json');
    expect(input.errorMessage).toBe('unknown');
    expect(input.retryCount).toBe(1);
    expect(input.originService).toBeNull();
    expect(input.originalEventId).toBeNull();
  });

  it('propagates DB errors so kafkajs retries the offset', async () => {
    const { deadLetters, consumer } = setup();
    deadLetters.archiveKafkaRecord.mockRejectedValueOnce(
      new Error('connection terminated'),
    );
    await expect(consumer.handleMessage(payload())).rejects.toThrow(
      'connection terminated',
    );
  });

  it('can be disabled', () => {
    const deadLetters = { archiveKafkaRecord: jest.fn() };
    const config = { get: jest.fn().mockReturnValue('false') };
    const consumer = new DlqArchiverConsumer(
      deadLetters as never,
      config as never,
    );
    const refresh = jest.spyOn(consumer, 'refresh');
    consumer.onModuleInit();
    expect(refresh).not.toHaveBeenCalled();
  });
});

describe('archiver helpers', () => {
  it('detects dead-letter topics', () => {
    expect(isDeadLetterTopic('audio.assembled.dlq')).toBe(true);
    expect(isDeadLetterTopic('.dlq')).toBe(false);
    expect(isDeadLetterTopic('audio.assembled')).toBe(false);
  });

  it('infers the origin service', () => {
    expect(originServiceOf({ 'x-dlq-source-service': 'api-gateway' })).toBe(
      'api-gateway',
    );
    expect(originServiceOf({ 'x-dlq-source-partition': '1' })).toBe(
      'ai-service',
    );
    expect(
      originServiceOf({ 'x-dlq-source-service': 'workflow-service' }),
    ).toBe('workflow-service');
    // The explicit header wins over the legacy partition-based guess.
    expect(
      originServiceOf({
        'x-dlq-source-service': 'ai-service',
        'x-dlq-source-partition': '0',
      }),
    ).toBe('ai-service');
    expect(originServiceOf({})).toBeNull();
  });

  it('decodes buffer headers', () => {
    expect(
      decodeHeaders({ a: Buffer.from('1'), b: 'x', c: undefined }),
    ).toEqual({ a: '1', b: 'x' });
  });
});
