import { DeadLetterRepository } from './dead-letter.repository';
import { DatabaseService } from '../database.service';

describe('DeadLetterRepository', () => {
  const query = jest.fn();
  const repository = new DeadLetterRepository({
    query,
  } as unknown as DatabaseService);

  beforeEach(() => {
    query.mockReset();
  });

  it('builds list filters and pagination', async () => {
    query.mockImplementation(async (sql: string): Promise<any> => {
      if (sql.includes('COUNT(*)')) return { rows: [{ total: '60' }] };
      if (sql.includes('DISTINCT topic'))
        return { rows: [{ topic: 'session.completed' }] };
      return { rows: [{ id: 'dl-1' }] };
    });

    const result = await repository.list({
      status: 'open',
      topic: 'session.completed',
      source: 'ai-service',
      searchPattern: '%abc%',
      limit: 100,
      offset: 25,
    });

    const [sql, values] = query.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain('resolution IS NULL');
    expect(sql).toContain('topic = $1');
    expect(sql).toContain('(source = $2 OR origin_service = $2)');
    expect(sql).toContain('event_id ILIKE $3');
    expect(sql).toContain('LIMIT $4 OFFSET $5');
    expect(values).toEqual([
      'session.completed',
      'ai-service',
      '%abc%',
      100,
      25,
    ]);
    expect(result).toEqual({
      rows: [{ id: 'dl-1' }],
      total: 60,
      topics: ['session.completed'],
    });
  });

  it('filters a resolved status by value and skips the filter for all', async () => {
    query.mockResolvedValue({ rows: [] });
    await repository.list({ status: 'replayed', limit: 25, offset: 0 });
    expect(query.mock.calls[0][0]).toContain('resolution = $1');

    query.mockClear();
    await repository.list({ status: 'all', limit: 25, offset: 0 });
    expect(query.mock.calls[0][0]).not.toContain('WHERE');
  });

  it('locks a row without waiting so concurrent operators lose fast', async () => {
    const client = { query: jest.fn().mockResolvedValue({ rows: [] }) };
    await expect(
      repository.lockByIdNoWait(client as never, 'dl-1'),
    ).resolves.toBeNull();
    expect(client.query.mock.calls[0][0]).toContain('FOR UPDATE NOWAIT');
  });

  it('marks replayed and discarded on the transaction client', async () => {
    const client = {
      query: jest.fn().mockResolvedValue({ rows: [{ id: 'dl-1' }] }),
    };
    await repository.markReplayed(client as never, 'dl-1', 'actor');
    expect(client.query).toHaveBeenLastCalledWith(
      expect.stringContaining('replay_count = replay_count + 1'),
      ['dl-1', 'actor'],
    );
    await repository.markDiscarded(client as never, 'dl-1', 'actor', 'note');
    expect(client.query).toHaveBeenLastCalledWith(
      expect.stringContaining("resolution = 'discarded'"),
      ['dl-1', 'actor', 'note'],
    );
  });

  it('archives a DLQ record idempotently', async () => {
    query.mockResolvedValue({ rowCount: 1 });
    await repository.archiveKafkaRecord({
      source: 'kafka.dlq',
      eventId: 't.dlq:0:1',
      topic: 't',
      aggregateId: null,
      eventType: null,
      payloadJson: '"raw"',
      errorMessage: 'why',
      retryCount: 1,
      failedAtIso: '2026-10-18T09:00:00.000Z',
      originService: null,
      originalEventId: null,
      messageKey: null,
      headersJson: '{}',
    });
    const [sql, params] = query.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain('ON CONFLICT (source, event_id) DO NOTHING');
    expect(params).toHaveLength(13);
    expect(params[0]).toBe('kafka.dlq');
    expect(params[1]).toBe('t.dlq:0:1');
    expect(params[5]).toBe('"raw"');
  });

  it('upserts an outbox dead letter on the transaction client', async () => {
    const client = { query: jest.fn().mockResolvedValue({ rowCount: 1 }) };
    await repository.upsertOutboxFailure(client as never, {
      source: 'api-gateway.outbox',
      eventId: 'e1',
      topic: 't',
      aggregateType: 'agg',
      aggregateId: 'a1',
      eventType: 'x',
      payloadJson: '{}',
      errorMessage: 'boom',
      retryCount: 5,
    });
    const [sql, params] = client.query.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain('ON CONFLICT (source, event_id) DO UPDATE');
    expect(params).toEqual([
      'api-gateway.outbox',
      'e1',
      't',
      'agg',
      'a1',
      'x',
      '{}',
      'boom',
      5,
    ]);
  });

  it('upserts a consumer failure so a repeat refreshes the record', async () => {
    query.mockResolvedValue({ rowCount: 1 });
    await repository.upsertConsumerFailure({
      source: 'api-gateway.kafka-consumer',
      eventId: 'event-poison',
      topic: 'cv.processed',
      payloadJson: '{"fileId":"file-1"}',
      errorMessage: 'invalid payload',
      retryCount: 3,
    });
    const [sql, params] = query.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain('INSERT INTO event_dead_letters');
    expect(sql).toContain('ON CONFLICT (source, event_id) DO UPDATE');
    expect(params).toEqual([
      'api-gateway.kafka-consumer',
      'event-poison',
      'cv.processed',
      '{"fileId":"file-1"}',
      'invalid payload',
      3,
    ]);
  });
});
