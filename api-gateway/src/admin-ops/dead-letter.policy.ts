import type { IHeaders } from 'kafkajs';
import { redactString } from './pii-redaction';
import {
  DeadLetterRow,
  DeadLetterSummary,
  REPLAY_COUNT_HEADER,
  REPLAYED_BY_HEADER,
  REPLAYED_FROM_HEADER,
} from './dead-letter.types';

/** Pure dead-letter policy: row -> summary mapping and replay payload/headers. */
function iso(value: Date | string | null): string | null {
  if (value === null || value === undefined) return null;
  return value instanceof Date
    ? value.toISOString()
    : new Date(value).toISOString();
}

function statusOf(row: DeadLetterRow): DeadLetterSummary['status'] {
  if (row.resolution === 'discarded') return 'discarded';
  if (row.resolution === 'replayed') return 'replayed';
  return 'open';
}

export function toSummary(row: DeadLetterRow): DeadLetterSummary {
  return {
    id: row.id,
    source: row.source,
    originService: row.origin_service,
    topic: row.topic,
    eventId: row.original_event_id ?? row.event_id,
    eventType: row.event_type,
    aggregateId: row.aggregate_id,
    errorMessage: redactString(row.error_message ?? ''),
    retryCount: Number(row.retry_count ?? 0),
    failedAt: iso(row.failed_at) ?? '',
    status: statusOf(row),
    resolvedAt: iso(row.resolved_at),
    resolvedBy: row.resolved_by,
    resolutionNote: row.resolution_note,
    replayCount: Number(row.replay_count ?? 0),
    lastReplayedAt: iso(row.last_replayed_at),
  };
}

/** The exact bytes to republish: raw text is stored as a JSON string. */
export function replayValue(payload: unknown): string | null {
  if (payload === null || payload === undefined) return null;
  return typeof payload === 'string' ? payload : JSON.stringify(payload);
}

/** Original headers minus the `x-dlq-*` bookkeeping, plus who replayed it. */
export function replayHeaders(
  row: DeadLetterRow,
  actorUserId: string,
): IHeaders {
  const headers: IHeaders = {};
  for (const [key, value] of Object.entries(row.headers ?? {})) {
    if (key.toLowerCase().startsWith('x-dlq-')) continue;
    if (key === REPLAYED_BY_HEADER || key === REPLAYED_FROM_HEADER) continue;
    if (key === REPLAY_COUNT_HEADER) continue;
    headers[key] = String(value);
  }
  headers[REPLAYED_BY_HEADER] = actorUserId;
  headers[REPLAYED_FROM_HEADER] = row.id;
  headers[REPLAY_COUNT_HEADER] = String(Number(row.replay_count ?? 0) + 1);
  return headers;
}
