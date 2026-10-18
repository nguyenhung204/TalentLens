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
    const db = {
      query: jest.fn().mockResolvedValue({ rowCount: 1, rows: [] }),
    };
    const config = { get: jest.fn().mockReturnValue(undefined) };
    return {
      db,
      consumer: new DlqArchiverConsumer(db as never, config as never),
    };
  }

  it('archives a DLQ record idempotently keyed by dlq topic/partition/offset', async () => {
    const { db, consumer } = setup();
    await consumer.handleMessage(payload());

    const [sql, values] = db.query.mock.calls[0];
    expect(sql).toContain('ON CONFLICT (source, event_id) DO NOTHING');
    expect(values[0]).toBe('kafka.dlq');
    expect(values[1]).toBe('session.completed.dlq:2:42');
    expect(values[2]).toBe('session.completed');
    expect(values[3]).toBe('sess-1');
    expect(values[4]).toBe('session.completed');
    // raw value kept as a JSON string so a replay republishes the exact bytes
    expect(JSON.parse(values[5])).toBe(payload().message.value!.toString());
    expect(values[6]).toBe('missing field');
    expect(values[7]).toBe(5);
    expect(values[8]).toBe(new Date(1760778000000).toISOString());
    expect(values[9]).toBe('ai-service');
    expect(values[10]).toBe('evt-1');
    expect(values[11]).toBe('sess-1');
    expect(JSON.parse(values[12])).toMatchObject({
      'x-dlq-reason': 'missing field',
    });
  });

  it('re-archiving the same record issues the same key (no duplicate row)', async () => {
    const { db, consumer } = setup();
    await consumer.handleMessage(payload());
    await consumer.handleMessage(payload());
    expect(db.query.mock.calls[0][1][1]).toBe(db.query.mock.calls[1][1][1]);
  });

  it('handles non-JSON values and missing headers', async () => {
    const { db, consumer } = setup();
    await consumer.handleMessage(
      payload({ value: Buffer.from('not json'), headers: {}, key: null }),
    );
    const values = db.query.mock.calls[0][1];
    expect(values[2]).toBe('session.completed');
    expect(JSON.parse(values[5])).toBe('not json');
    expect(values[6]).toBe('unknown');
    expect(values[7]).toBe(1);
    expect(values[9]).toBeNull();
    expect(values[10]).toBeNull();
  });

  it('propagates DB errors so kafkajs retries the offset', async () => {
    const { db, consumer } = setup();
    db.query.mockRejectedValueOnce(new Error('connection terminated'));
    await expect(consumer.handleMessage(payload())).rejects.toThrow(
      'connection terminated',
    );
  });

  it('can be disabled', () => {
    const db = { query: jest.fn() };
    const config = { get: jest.fn().mockReturnValue('false') };
    const consumer = new DlqArchiverConsumer(db as never, config as never);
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
