import { NotFoundException } from '@nestjs/common';
import { GetOutboxEventUseCase } from './get-outbox-event.use-case';
import { ListOutboxUseCase } from './list-outbox.use-case';
import { RetryOutboxEventUseCase } from './retry-outbox-event.use-case';

const ID = '00000000-0000-4000-8000-0000000000aa';
const DLQ = '00000000-0000-4000-8000-0000000000dd';

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: ID,
    topic: 'interview.completed',
    event_type: 'InterviewCompleted',
    aggregate_type: 'session',
    aggregate_id: 's-1',
    status: 'failed',
    retry_count: 5,
    error_message: 'boom for ann@example.com',
    created_at: new Date('2026-11-08T01:00:00Z'),
    next_attempt_at: null,
    payload: { email: 'ann@example.com', note: 'call +84 912 345 678' },
    ...overrides,
  };
}

function setup(found: unknown = row(), open: unknown = null) {
  const client = { tx: true };
  const outboxEvents = {
    listAdmin: jest.fn().mockResolvedValue({ rows: [row()], total: 21 }),
    findAdminById: jest.fn().mockResolvedValue(found),
    resetFailedToPending: jest.fn().mockResolvedValue(1),
  };
  const deadLetters = {
    findOpenBySourceEvent: jest.fn().mockResolvedValue(open),
  };
  const replay = { execute: jest.fn().mockResolvedValue({}) };
  const audit = { record: jest.fn().mockResolvedValue(undefined) };
  const tx = {
    execute: jest.fn((work: (c: unknown) => unknown) => work(client)),
  };
  const retry = new RetryOutboxEventUseCase(
    outboxEvents as never,
    deadLetters as never,
    replay as never,
    tx as never,
    audit as never,
  );
  return { client, outboxEvents, deadLetters, replay, audit, retry };
}

describe('RetryOutboxEventUseCase (E5, AC7.2)', () => {
  it('delegates to the DLQ replay when an open dead letter exists', async () => {
    const f = setup(row(), { id: DLQ });
    await expect(f.retry.execute(ID, 'actor')).resolves.toEqual({
      id: ID,
      status: 'pending',
      via: 'dead_letter',
    });
    expect(f.deadLetters.findOpenBySourceEvent).toHaveBeenCalledWith(
      'api-gateway.outbox',
      ID,
    );
    expect(f.replay.execute).toHaveBeenCalledWith(DLQ, 'actor', false, {
      requireFailedOutbox: true,
    });
    expect(f.outboxEvents.resetFailedToPending).not.toHaveBeenCalled();
    expect(f.audit.record).not.toHaveBeenCalled();
  });

  it('resets directly with one outbox.retry audit in the same tx', async () => {
    const f = setup();
    await expect(f.retry.execute(ID, 'actor')).resolves.toEqual({
      id: ID,
      status: 'pending',
      via: 'direct',
    });
    expect(f.outboxEvents.resetFailedToPending).toHaveBeenCalledWith(
      f.client,
      ID,
    );
    expect(f.audit.record).toHaveBeenCalledTimes(1);
    expect(f.audit.record).toHaveBeenCalledWith(
      {
        actorUserId: 'actor',
        action: 'outbox.retry',
        entityType: 'outbox_event',
        entityId: ID,
        payload: {
          topic: 'interview.completed',
          eventType: 'InterviewCompleted',
          retryCountBefore: 5,
        },
      },
      f.client,
    );
    expect(f.replay.execute).not.toHaveBeenCalled();
  });

  it('answers 409 NOT_FAILED for a pending row, without audit', async () => {
    const f = setup(row({ status: 'pending' }));
    await expect(f.retry.execute(ID, 'actor')).rejects.toMatchObject({
      response: { statusCode: 409, code: 'NOT_FAILED' },
    });
    expect(f.audit.record).not.toHaveBeenCalled();
  });

  it('answers 409 NOT_FAILED when another admin reset it first', async () => {
    const f = setup();
    f.outboxEvents.resetFailedToPending.mockResolvedValue(0);
    await expect(f.retry.execute(ID, 'actor')).rejects.toMatchObject({
      response: { code: 'NOT_FAILED' },
    });
    expect(f.audit.record).not.toHaveBeenCalled();
  });

  it('answers 404 for an unknown id', async () => {
    const f = setup(null);
    await expect(f.retry.execute(ID, 'actor')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});

describe('ListOutboxUseCase / GetOutboxEventUseCase (E3/E4, AC7.1)', () => {
  it('lists failed rows by default, paginated, without payload', async () => {
    const f = setup();
    const list = new ListOutboxUseCase(f.outboxEvents as never);
    const page = await list.execute({ page: 2, pageSize: 20, topic: '  ' });
    expect(f.outboxEvents.listAdmin).toHaveBeenCalledWith(
      { status: 'failed', topic: undefined },
      { limit: 20, offset: 20 },
    );
    expect(page).toMatchObject({ total: 21, page: 2, totalPages: 2 });
    expect(page.items[0]).not.toHaveProperty('payload');
    expect(page.items[0]).toMatchObject({
      eventType: 'InterviewCompleted',
      retryCount: 5,
      createdAt: '2026-11-08T01:00:00.000Z',
    });
    expect(page.items[0].errorMessage).not.toContain('ann@example.com');
  });

  it('returns the redacted payload and the open dead letter id', async () => {
    const f = setup(row(), { id: DLQ });
    const get = new GetOutboxEventUseCase(
      f.outboxEvents as never,
      f.deadLetters as never,
    );
    const detail = await get.execute(ID);
    expect(detail.openDeadLetterId).toBe(DLQ);
    expect(JSON.stringify(detail.payload)).not.toContain('ann@example.com');
    expect(JSON.stringify(detail.payload)).not.toContain('912 345 678');
  });

  it('answers 404 for an unknown event', async () => {
    const f = setup(null);
    const get = new GetOutboxEventUseCase(
      f.outboxEvents as never,
      f.deadLetters as never,
    );
    await expect(get.execute(ID)).rejects.toBeInstanceOf(NotFoundException);
  });
});
