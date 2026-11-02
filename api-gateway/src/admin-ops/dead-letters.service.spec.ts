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
  const client = { sentinel: 'tx-client' };
  const deadLetters = {
    findById: jest.fn(async () => current),
    lockByIdNoWait: jest.fn(async () => current),
    markReplayed: jest.fn(async () => ({ ...current, resolution: 'replayed' })),
    markDiscarded: jest.fn(async () => ({
      ...current,
      resolution: 'discarded',
    })),
    list: jest.fn(),
  };
  const outboxEvents = { resetFailedToPending: jest.fn(async () => 1) };
  const processedEvents = {
    clearGatewayMarker: jest.fn(async () => undefined),
  };
  const tx = {
    execute: jest.fn((work: (c: unknown) => unknown) => work(client)),
  };
  const audit = { record: jest.fn().mockResolvedValue(undefined) };
  const producer = { send: jest.fn().mockResolvedValue([]) };
  const service = new DeadLettersService(
    deadLetters as never,
    outboxEvents as never,
    processedEvents as never,
    tx as never,
    audit as never,
    producer as never,
  );
  return {
    service,
    deadLetters,
    outboxEvents,
    processedEvents,
    client,
    audit,
    producer,
  };
}

describe('DeadLettersService', () => {
  it('replays to the original topic with original key/headers plus x-replayed-by, and audits', async () => {
    const { service, producer, audit, client, deadLetters } = setup();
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
    expect(deadLetters.markReplayed).toHaveBeenCalledWith(client, ID, ACTOR);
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
    expect(ai.processedEvents.clearGatewayMarker).not.toHaveBeenCalled();

    const gw = setup(row({ origin_service: 'api-gateway' }));
    await gw.service.replay(ID, ACTOR);
    expect(gw.processedEvents.clearGatewayMarker).toHaveBeenCalledWith('evt-1');
  });

  it('re-arms a failed outbox row instead of publishing directly', async () => {
    const outboxId = '33333333-3333-4333-8333-333333333333';
    const { service, producer, client, outboxEvents } = setup(
      row({
        source: 'api-gateway.outbox',
        event_id: outboxId,
        origin_service: null,
      }),
    );
    await service.replay(ID, ACTOR);
    expect(outboxEvents.resetFailedToPending).toHaveBeenCalledWith(
      client,
      outboxId,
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
    const { service, deadLetters } = setup();
    deadLetters.lockByIdNoWait.mockImplementationOnce(async () => {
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
    const { service, audit, client, deadLetters } = setup();
    await expect(service.discard(ID, ACTOR, '')).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(service.discard(ID, ACTOR, '  x ')).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(audit.record).not.toHaveBeenCalled();

    const result = await service.discard(ID, ACTOR, '  test data  ');
    expect(deadLetters.markDiscarded).toHaveBeenCalledWith(
      client,
      ID,
      ACTOR,
      'test data',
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

  it('clamps pagination, escapes the search term and maps rows', async () => {
    const { service, deadLetters } = setup();
    deadLetters.list.mockResolvedValue({
      rows: [row()],
      total: 60,
      topics: ['session.completed'],
    });
    const page = await service.list({
      status: 'open',
      topic: 'session.completed',
      q: '50%_x',
      limit: 500,
      offset: 25,
    });
    expect(deadLetters.list).toHaveBeenCalledWith({
      status: 'open',
      topic: 'session.completed',
      source: undefined,
      searchPattern: '%50\\%\\_x%',
      limit: 100,
      offset: 25,
    });
    expect(page.total).toBe(60);
    expect(page.limit).toBe(100);
    expect(page.topics).toEqual(['session.completed']);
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
