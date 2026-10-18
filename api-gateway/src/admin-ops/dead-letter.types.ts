/** `event_dead_letters.source` for records archived from `<topic>.dlq`. */
export const KAFKA_DLQ_SOURCE = 'kafka.dlq';
/** Gateway rows: outbox rows that exhausted their retries. */
export const OUTBOX_SOURCE = 'api-gateway.outbox';
/** Gateway rows: consumer DLQ publish failed, parked in the table directly. */
export const GATEWAY_CONSUMER_SOURCE = 'api-gateway.kafka-consumer';

/** Header added to every replayed record (who asked for it). */
export const REPLAYED_BY_HEADER = 'x-replayed-by';
export const REPLAYED_FROM_HEADER = 'x-replayed-from';
export const REPLAY_COUNT_HEADER = 'x-replay-count';
/**
 * Origin set by every DLQ publisher: "api-gateway", "ai-service",
 * "workflow-service". Records parked before R4-F may lack it.
 */
export { DLQ_HEADER_SOURCE_SERVICE as DLQ_SOURCE_SERVICE_HEADER } from '../kafka/kafka-dead-letter.service';
/** Legacy fallback: only ai-service adds the source position. */
export const DLQ_SOURCE_PARTITION_HEADER = 'x-dlq-source-partition';

export const MAX_BATCH_REPLAY = 100;
export const DEAD_LETTER_PAGE_DEFAULT = 25;
export const DEAD_LETTER_PAGE_MAX = 100;

export type DeadLetterStatus = 'open' | 'replayed' | 'discarded' | 'all';
export type DeadLetterResolution = 'replayed' | 'discarded';

export interface DeadLetterRow {
  id: string;
  source: string;
  event_id: string;
  topic: string;
  aggregate_type: string | null;
  aggregate_id: string | null;
  event_type: string | null;
  payload: unknown;
  error_message: string;
  retry_count: number;
  failed_at: Date | string;
  resolved_at: Date | string | null;
  resolution: DeadLetterResolution | null;
  resolved_by: string | null;
  resolution_note: string | null;
  replay_count: number;
  last_replayed_at: Date | string | null;
  origin_service: string | null;
  original_event_id: string | null;
  message_key: string | null;
  headers: Record<string, string> | null;
}

export interface DeadLetterListFilter {
  topic?: string;
  source?: string;
  status?: DeadLetterStatus;
  q?: string;
  limit?: number;
  offset?: number;
}

export interface DeadLetterSummary {
  id: string;
  source: string;
  originService: string | null;
  topic: string;
  eventId: string;
  eventType: string | null;
  aggregateId: string | null;
  errorMessage: string;
  retryCount: number;
  failedAt: string;
  status: Exclude<DeadLetterStatus, 'all'>;
  resolvedAt: string | null;
  resolvedBy: string | null;
  resolutionNote: string | null;
  replayCount: number;
  lastReplayedAt: string | null;
}

export interface DeadLetterDetail extends DeadLetterSummary {
  /** PII-redacted payload (decoded from JSON when possible). */
  payload: unknown;
  /** PII-redacted Kafka headers. */
  headers: Record<string, unknown>;
  messageKey: string | null;
  replayable: boolean;
}

export interface DeadLetterPage {
  items: DeadLetterSummary[];
  total: number;
  limit: number;
  offset: number;
  topics: string[];
}

export interface BatchReplayResult {
  id: string;
  ok: boolean;
  error?: string;
}
