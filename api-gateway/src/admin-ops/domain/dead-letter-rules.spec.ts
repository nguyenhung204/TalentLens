import {
  clampPage,
  consumerEventId,
  isDiscarded,
  isParkedByGateway,
  isReplayableViaOutbox,
  isUuid,
  normalizeDiscardNote,
  searchPattern,
  uniqueIds,
} from './dead-letter-rules';
import type { DeadLetterRow } from '../dead-letter.types';

const UUID = '33333333-3333-4333-8333-333333333333';

function row(overrides: Partial<DeadLetterRow> = {}): DeadLetterRow {
  return {
    id: UUID,
    source: 'kafka.dlq',
    event_id: 'session.completed.dlq:0:42',
    topic: 'session.completed',
    aggregate_type: null,
    aggregate_id: null,
    event_type: null,
    payload: null,
    error_message: '',
    retry_count: 0,
    failed_at: new Date(0),
    resolved_at: null,
    resolution: null,
    resolved_by: null,
    resolution_note: null,
    replay_count: 0,
    last_replayed_at: null,
    origin_service: 'ai-service',
    original_event_id: null,
    message_key: null,
    headers: null,
    ...overrides,
  };
}

describe('dead-letter-rules', () => {
  it('clamps limit to 1..100 (default 25) and offset to >= 0', () => {
    expect(clampPage({})).toEqual({ limit: 25, offset: 0 });
    expect(clampPage({ limit: 500, offset: 25 })).toEqual({
      limit: 100,
      offset: 25,
    });
    expect(clampPage({ limit: 0, offset: -5 })).toEqual({
      limit: 1,
      offset: 0,
    });
    expect(clampPage({ limit: 7.9, offset: 2.5 })).toEqual({
      limit: 7,
      offset: 2,
    });
  });

  it('escapes LIKE metacharacters in the search term', () => {
    expect(searchPattern('50%_x\\')).toBe('%50\\%\\_x\\\\%');
    expect(searchPattern(undefined)).toBeUndefined();
    expect(searchPattern('')).toBeUndefined();
  });

  it('accepts a trimmed note of 3..1000 chars only', () => {
    expect(normalizeDiscardNote('  test data  ')).toBe('test data');
    expect(normalizeDiscardNote('  x ')).toBeNull();
    expect(normalizeDiscardNote('')).toBeNull();
    expect(normalizeDiscardNote(undefined)).toBeNull();
    expect(normalizeDiscardNote(42)).toBeNull();
    expect(normalizeDiscardNote('x'.repeat(1000))).toHaveLength(1000);
    expect(normalizeDiscardNote('x'.repeat(1001))).toBeNull();
  });

  it('dedupes ids preserving order and validates the uuid shape', () => {
    expect(uniqueIds([UUID, 'b', UUID, 1])).toEqual([UUID, 'b', '1']);
    expect(isUuid(UUID)).toBe(true);
    expect(isUuid(UUID.toUpperCase())).toBe(true);
    expect(isUuid('nope')).toBe(false);
  });

  it('derives discarded state and the consumer event id', () => {
    expect(isDiscarded(row({ resolution: 'discarded' }))).toBe(true);
    expect(isDiscarded(row({ resolution: 'replayed' }))).toBe(false);
    expect(consumerEventId(row({ original_event_id: 'evt-1' }))).toBe('evt-1');
    expect(consumerEventId(row())).toBe('session.completed.dlq:0:42');
  });

  it('detects rows parked by the gateway (source or origin)', () => {
    expect(isParkedByGateway(row())).toBe(false);
    expect(isParkedByGateway(row({ origin_service: 'api-gateway' }))).toBe(
      true,
    );
    expect(
      isParkedByGateway(row({ source: 'api-gateway.kafka-consumer' })),
    ).toBe(true);
  });

  it('replays via outbox only for outbox rows with a uuid event id', () => {
    expect(
      isReplayableViaOutbox(
        row({ source: 'api-gateway.outbox', event_id: UUID }),
      ),
    ).toBe(true);
    expect(
      isReplayableViaOutbox(
        row({ source: 'api-gateway.outbox', event_id: 'legacy:1' }),
      ),
    ).toBe(false);
    expect(isReplayableViaOutbox(row({ event_id: UUID }))).toBe(false);
  });
});
