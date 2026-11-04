import type { DeadLetterRow } from '../dead-letter.types';

/**
 * Pure dead-letter triage rules (no framework, no HTTP): paging clamps, LIKE
 * escaping, discard-note bounds, id shape and the replay-path predicates.
 * HTTP exceptions for the violations live in `application/`.
 */

/** Gateway rows: outbox rows that exhausted their retries. */
export const OUTBOX_SOURCE = 'api-gateway.outbox';
/** Gateway rows: consumer DLQ publish failed, parked in the table directly. */
export const GATEWAY_CONSUMER_SOURCE = 'api-gateway.kafka-consumer';

export const MAX_BATCH_REPLAY = 100;
export const DEAD_LETTER_PAGE_DEFAULT = 25;
export const DEAD_LETTER_PAGE_MAX = 100;
export const MIN_NOTE_LENGTH = 3;
export const MAX_NOTE_LENGTH = 1000;

export const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(id: string): boolean {
  return UUID_RE.test(id);
}

/** `limit` clamped to 1..DEAD_LETTER_PAGE_MAX (default 25), `offset` >= 0. */
export function clampPage(filter: { limit?: number; offset?: number }): {
  limit: number;
  offset: number;
} {
  return {
    limit: Math.min(
      DEAD_LETTER_PAGE_MAX,
      Math.max(1, Math.floor(filter.limit ?? DEAD_LETTER_PAGE_DEFAULT)),
    ),
    offset: Math.max(0, Math.floor(filter.offset ?? 0)),
  };
}

/** `%term%` with `\`, `%` and `_` escaped; `undefined` when no term. */
export function searchPattern(q: string | undefined): string | undefined {
  return q ? `%${q.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%` : undefined;
}

/** Trimmed note when it is 3..1000 chars, otherwise `null`. */
export function normalizeDiscardNote(note: unknown): string | null {
  const trimmed = typeof note === 'string' ? note.trim() : '';
  return trimmed.length < MIN_NOTE_LENGTH || trimmed.length > MAX_NOTE_LENGTH
    ? null
    : trimmed;
}

/** Distinct ids as strings, in first-seen order. */
export function uniqueIds(ids: unknown[]): string[] {
  return [...new Set(ids.map(String))];
}

export function isDiscarded(row: DeadLetterRow): boolean {
  return row.resolution === 'discarded';
}

/** The event id the consumer deduplicates on (original id when known). */
export function consumerEventId(row: DeadLetterRow): string | null {
  return row.original_event_id ?? row.event_id;
}

/**
 * Rows parked by this gateway also carry a "processed" marker that must be
 * cleared before a replay, or the consumer would skip the replayed record.
 */
export function isParkedByGateway(row: DeadLetterRow): boolean {
  return (
    row.source === GATEWAY_CONSUMER_SOURCE ||
    row.origin_service === 'api-gateway'
  );
}

/** Outbox rows are replayed by re-arming the outbox row (needs its uuid). */
export function isReplayableViaOutbox(row: DeadLetterRow): boolean {
  return row.source === OUTBOX_SOURCE && isUuid(row.event_id);
}
