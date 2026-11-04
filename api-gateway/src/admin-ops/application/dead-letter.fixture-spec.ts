import type { DeadLetterRow } from '../dead-letter.types';

/** Shared fixtures for the dead-letter use-case specs (test-only helper). */
export const ID = '11111111-1111-4111-8111-111111111111';
export const ACTOR = '22222222-2222-4222-8222-222222222222';

export function row(overrides: Partial<DeadLetterRow> = {}): DeadLetterRow {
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

/** Mocks shared by the replay/discard/get specs; `commit` fires after the tx callback. */
export function mocks(current: DeadLetterRow | null = row()) {
  const client = { sentinel: 'tx-client' };
  const commit = jest.fn();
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
    execute: jest.fn(async (work: (c: unknown) => Promise<unknown>) => {
      const result = await work(client);
      commit();
      return result;
    }),
  };
  const audit = { record: jest.fn().mockResolvedValue(undefined) };
  const producer = { send: jest.fn().mockResolvedValue([]) };
  return {
    client,
    commit,
    deadLetters,
    outboxEvents,
    processedEvents,
    tx,
    audit,
    producer,
  };
}

export const callOrder = (fn: jest.Mock, call = 0): number =>
  fn.mock.invocationCallOrder[call];
