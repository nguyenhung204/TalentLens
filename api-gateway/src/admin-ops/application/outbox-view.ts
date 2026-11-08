import type { OutboxAdminRow } from '../../database';
import type { OutboxItem } from '../domain/outbox-rules';
import { redactPii } from '../pii-redaction';

function iso(value: Date | string | null): string | null {
  return value === null ? null : new Date(value).toISOString();
}

/** List row to API item; the error message is PII-redacted and at most 500 chars. */
export function toOutboxItem(row: OutboxAdminRow): OutboxItem {
  return {
    id: row.id,
    topic: row.topic,
    eventType: row.event_type,
    aggregateType: row.aggregate_type,
    aggregateId: row.aggregate_id,
    status: row.status,
    retryCount: Number(row.retry_count ?? 0),
    errorMessage:
      row.error_message === null
        ? null
        : String(redactPii(row.error_message)).slice(0, 500),
    createdAt: iso(row.created_at) ?? '',
    nextAttemptAt: iso(row.next_attempt_at),
  };
}
