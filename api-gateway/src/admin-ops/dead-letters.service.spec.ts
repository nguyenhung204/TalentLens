import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { DeadLettersService, replayHeaders } from './dead-letters.service';
import type { DeadLetterRow } from './dead-letter.types';

const ID = '11111111-1111-4111-8111-111111111111';
const ACTOR = '22222222-2222-4222-8222-222222222222';

function row(overrides: Partial<DeadLetterRow> = {}): DeadLetterRow {
  return {
    id: ID,
    source: 'kafka.dlq',
    event_id: 'session.completed.dlq:0:42',
    topic: 'session.completed',
    aggregate_type: null,
    aggregate_id: 'sess-1',
    event_type: 'session.completed',
    payload: JSON.stringify({
      event_id: 'evt-1',
      payload: { sessionId: 'sess-1', email: 'a@b.co' },
    }),
    error_message: 'boom for a@b.co',
    retry_count: 5,
    failed_at: new Date('2026-10-18T09:00:00Z'),
    resolved_at: null,
    resolution: null,
    resolved_by: null,
    resolution_note: null,
    replay_count: 0,
    last_replayed_at: null,
    origin_service: 'ai-service',
    original_event_id: 'evt-1',
    message_key: 'sess-1',
    headers: {
      traceparent: 'tp',
      'x-dlq-reason': 'boom',
      'x-dlq-source-topic': 'session.completed',
      'x-dlq-attempts': '5',
    },
    ...overrides,
  };
}

function setup(current: DeadLetterRow | null = row()) {
  const clientQuery = jest.fn(async (sql: string, _values?: unknown): Promise<any> => {
    if (sql.includes('FOR UPDATE NOWAIT'))
      return { rows: current ? [current] : [] };
    if (sql.startsWith('UPDATE event_dead_letters')) {
      return {
        rows: [
          {
            ...current,
            resolution: sql.includes("'discarded'") ? 'discarded' : 'replayed',
          },
        ],
      };
    }
    if (sql.includes('UPDATE outbox_events')) return { rowCount: 1, rows: [] };
    return { rows: [], rowCount: 0 };
  });
  const client = { query: clientQuery };
  const db = {
    query: jest.fn(async (sql: string, _values?: unknown): Promise<any> => {
      if (sql.includes('FROM event_dead_letters WHERE id'))
        return { rows: current ? [current] : [] };
      return { rows: [], rowCount: 0 };
    }),
  };
  const tx = {
    execute: jest.fn((work: (c: unknown) => unknown) => work(client)),
  };
  const audit = { record: jest.fn().mockResolvedValue(undefined) };
  const producer = { send: jest.fn().mockResolvedValue([]) };
  const service = new DeadLettersService(
    db as never,
    tx as never,
    audit as never,
    producer as never,
  );
  return { service, db, client, audit, producer };
}

describe('DeadLettersService', () => {
  it('replays to the original topic with original key/headers plus x-replayed-by, and audits', async () => {
    const { service, producer, audit, client } = setup();
    const result = await service.replay(ID, ACTOR);

    expect(producer.send).toHaveBeenCalledTimes(1);
    const sent = producer.send.mock.calls[0][0];
    expect(sent.topic).toBe('session.completed');
    expect(sent.messages[0].key).toBe('sess-1');
    expect(sent.messages[0].value).toBe(row().payload);
    expect(sent.messages[0].headers).toEqual({
      traceparent: 'tp',
      'x-replayed-by': ACTOR,
      'x-replayed-from': ID,
      'x-replay-count': '1',
    });
    expect(client.query).toHaveBeenCalledWith(
      expect.stringContaining('replay_count = replay_count + 1'),
      [ID, ACTOR],
    );
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        actorUserId: ACTOR,
        action: 'dead_letter.replay',
        entityId: ID,
        payload: expect.objectContaining({
          topic: 'session.completed',
          via: 'kafka',
        }),
      }),
      client,
    );
    expect(result.status).toBe('replayed');
  });

  it('clears the gateway processed marker only for events the gateway parked', async () => {
    const ai = setup();
    await ai.service.replay(ID, ACTOR);
    expect(ai.db.query).not.toHaveBeenCalledWith(
      expect.stringContaining('DELETE FROM processed_events'),
      expect.anything(),
    );

    const gw = setup(row({ origin_service: 'api-gateway' }));
    await gw.service.replay(ID, ACTOR);
    expect(gw.db.query).toHaveBeenCalledWith(
      expect.stringContaining('DELETE FROM processed_events'),
      ['evt-1'],
    );
  });

  it('re-arms a failed outbox row instead of publishing directly', async () => {
    const outboxId = '33333333-3333-4333-8333-333333333333';
    const { service, producer, client } = setup(
      row({
        source: 'api-gateway.outbox',
        event_id: outboxId,
        origin_service: null,
      }),
    );
    await service.replay(ID, ACTOR);
    expect(client.query).toHaveBeenCalledWith(
      expect.stringContaining('UPDATE outbox_events'),
      [outboxId],
    );
    expect(producer.send).not.toHaveBeenCalled();
  });

  it('refuses to replay a discarded event', async () => {
    const { service, producer } = setup(row({ resolution: 'discarded' }));
    await expect(service.replay(ID, ACTOR)).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(producer.send).not.toHaveBeenCalled();
  });

  it('maps a concurrent operator lock to 409', async () => {
    const { service, client } = setup();
    client.query.mockImplementationOnce(async () => {
      throw Object.assign(new Error('could not obtain lock'), {
        code: '55P03',
      });
    });
    await expect(service.replay(ID, ACTOR)).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('returns 404 for an unknown id and 400 for a malformed one', async () => {
    await expect(setup(null).service.detail(ID)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(setup().service.detail('nope')).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('requires a note to discard and records it in the audit log', async () => {
    const { service, audit, client } = setup();
    await expect(service.discard(ID, ACTOR, '')).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(service.discard(ID, ACTOR, '  x ')).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(audit.record).not.toHaveBeenCalled();

    const result = await service.discard(ID, ACTOR, '  test data  ');
    expect(client.query).toHaveBeenCalledWith(
      expect.stringContaining("resolution = 'discarded'"),
      [ID, ACTOR, 'test data'],
    );
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'dead_letter.discard',
        payload: expect.objectContaining({ note: 'test data' }),
      }),
      client,
    );
    expect(result.status).toBe('discarded');
  });

  it('redacts PII in the detail view (payload, error, headers)', async () => {
    const { service } = setup(
      row({
        headers: { authorization: 'Bearer abcdefghijkl', traceparent: 'tp' },
      }),
    );
    const detail = await service.detail(ID);
    expect(JSON.stringify(detail)).not.toContain('a@b.co');
    expect(detail.payload).toEqual({
      event_id: 'evt-1',
      payload: { sessionId: 'sess-1', email: '[redacted]' },
    });
    expect(detail.headers).toEqual({
      authorization: '[redacted]',
      traceparent: 'tp',
    });
    expect(detail.errorMessage).toBe('boom for [redacted]');
  });

  it('caps batch replay at 100 ids and reports per-id results', async () => {
    const { service } = setup();
    const many = Array.from(
      { length: 101 },
      (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
    );
    await expect(service.replayBatch(many, ACTOR)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(service.replayBatch([], ACTOR)).rejects.toBeInstanceOf(
      BadRequestException,
    );

    const results = await service.replayBatch([ID, ID], ACTOR);
    expect(results).toEqual([{ id: ID, ok: true }]);
  });

  it('builds list filters and pagination', async () => {
    const { service, db } = setup();
    db.query.mockImplementation(async (sql: string): Promise<any> => {
      if (sql.includes('COUNT(*)')) return { rows: [{ total: '60' }] };
      if (sql.includes('DISTINCT topic'))
        return { rows: [{ topic: 'session.completed' }] };
      return { rows: [row()] };
    });
    const page = await service.list({
      status: 'open',
      topic: 'session.completed',
      limit: 500,
      offset: 25,
    });
    const [sql, values] = db.query.mock.calls[0];
    expect(sql).toContain('resolution IS NULL');
    expect(sql).toContain('topic = $1');
    expect(values).toEqual(['session.completed', 100, 25]);
    expect(page.total).toBe(60);
    expect(page.limit).toBe(100);
    expect(page.items[0].eventId).toBe('evt-1');
    expect(page.items[0].errorMessage).toBe('boom for [redacted]');
  });
});

describe('replayHeaders', () => {
  it('drops x-dlq-* and previous replay headers', () => {
    const headers = replayHeaders(
      row({
        replay_count: 2,
        headers: { 'x-replayed-by': 'old', 'x-dlq-reason': 'r', a: '1' },
      }),
      ACTOR,
    );
    expect(headers).toEqual({
      a: '1',
      'x-replayed-by': ACTOR,
      'x-replayed-from': ID,
      'x-replay-count': '3',
    });
  });
});
