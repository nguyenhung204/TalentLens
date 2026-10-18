import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { PoolClient } from 'pg';
import type { IHeaders, Producer } from 'kafkajs';
import { DatabaseService, TransactionManager } from '../database';
import { KAFKA_PRODUCER } from '../outbox';
import { withTimeout } from '../common/async-utils';
import { AdminAuditService } from './admin-audit.service';
import { redactPayload, redactPii, redactString } from './pii-redaction';
import {
  BatchReplayResult,
  DEAD_LETTER_PAGE_DEFAULT,
  DEAD_LETTER_PAGE_MAX,
  DeadLetterDetail,
  DeadLetterListFilter,
  DeadLetterPage,
  DeadLetterRow,
  DeadLetterSummary,
  GATEWAY_CONSUMER_SOURCE,
  MAX_BATCH_REPLAY,
  OUTBOX_SOURCE,
  REPLAY_COUNT_HEADER,
  REPLAYED_BY_HEADER,
  REPLAYED_FROM_HEADER,
} from './dead-letter.types';

const REPLAY_PUBLISH_TIMEOUT_MS = 10_000;
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Postgres `lock_not_available` (FOR UPDATE NOWAIT lost the race). */
const PG_LOCK_NOT_AVAILABLE = '55P03';
const MIN_NOTE_LENGTH = 3;
const MAX_NOTE_LENGTH = 1000;

const SELECT_COLUMNS = `id, source, event_id, topic, aggregate_type, aggregate_id,
  event_type, payload, error_message, retry_count, failed_at, resolved_at,
  resolution, resolved_by, resolution_note, replay_count, last_replayed_at,
  origin_service, original_event_id, message_key, headers`;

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

/**
 * Operator triage of parked events (`event_dead_letters`): list, inspect
 * (PII redacted server-side), replay to the original topic, or discard with a
 * mandatory note. Every mutation writes `audit_logs`.
 *
 * Replay paths:
 * - outbox rows → the outbox row goes back to `pending`, so the regular relay
 *   republishes it with its usual key/trace headers;
 * - everything else → publish the stored raw value to the original topic with
 *   the original key/headers plus `x-replayed-by`. Consumers are idempotent by
 *   event id; when the *gateway* parked the message it also marked it
 *   processed, so that marker is cleared first or the replay would be skipped.
 */
@Injectable()
export class DeadLettersService {
  private readonly logger = new Logger(DeadLettersService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly tx: TransactionManager,
    private readonly audit: AdminAuditService,
    @Optional()
    @Inject(KAFKA_PRODUCER)
    private readonly producer?: Producer,
  ) {}

  async list(filter: DeadLetterListFilter): Promise<DeadLetterPage> {
    const limit = Math.min(
      DEAD_LETTER_PAGE_MAX,
      Math.max(1, Math.floor(filter.limit ?? DEAD_LETTER_PAGE_DEFAULT)),
    );
    const offset = Math.max(0, Math.floor(filter.offset ?? 0));
    const where: string[] = [];
    const values: unknown[] = [];
    const add = (clause: (p: string) => string, value: unknown) => {
      values.push(value);
      where.push(clause(`$${values.length}`));
    };
    const status = filter.status ?? 'open';
    if (status === 'open') where.push('resolution IS NULL');
    else if (status !== 'all') add((p) => `resolution = ${p}`, status);
    if (filter.topic) add((p) => `topic = ${p}`, filter.topic);
    if (filter.source) {
      add((p) => `(source = ${p} OR origin_service = ${p})`, filter.source);
    }
    if (filter.q) {
      add(
        (p) =>
          `(event_id ILIKE ${p} OR original_event_id ILIKE ${p} OR aggregate_id ILIKE ${p} OR error_message ILIKE ${p})`,
        `%${filter.q.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`,
      );
    }
    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';

    const [rows, count, topics] = await Promise.all([
      this.db.query<DeadLetterRow>(
        `SELECT ${SELECT_COLUMNS} FROM event_dead_letters ${whereSql}
         ORDER BY failed_at DESC, id DESC
         LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
        [...values, limit, offset],
      ),
      this.db.query<{ total: string }>(
        `SELECT COUNT(*)::text AS total FROM event_dead_letters ${whereSql}`,
        values,
      ),
      this.db.query<{ topic: string }>(
        'SELECT DISTINCT topic FROM event_dead_letters ORDER BY topic LIMIT 200',
      ),
    ]);
    return {
      items: rows.rows.map(toSummary),
      total: Number(count.rows[0]?.total ?? 0),
      limit,
      offset,
      topics: topics.rows.map((r) => r.topic),
    };
  }

  async detail(id: string): Promise<DeadLetterDetail> {
    const row = await this.findRow(id);
    return {
      ...toSummary(row),
      payload: redactPayload(row.payload),
      headers: redactPii(row.headers ?? {}) as Record<string, unknown>,
      messageKey: row.message_key ? redactString(row.message_key) : null,
      replayable: row.resolution !== 'discarded',
    };
  }

  async replay(
    id: string,
    actorUserId: string,
    batch = false,
  ): Promise<DeadLetterSummary> {
    assertUuid(id);
    const preview = await this.findRow(id);
    if (preview.resolution === 'discarded') {
      throw new ConflictException(
        'Dead letter was discarded and cannot be replayed',
      );
    }
    // Clear the gateway's "already processed" marker *before* publishing and
    // outside the transaction: the consumer may read the replayed record
    // before our COMMIT, and must not see a stale marker then.
    await this.clearGatewayMarker(preview);

    const updated = await this.lockAndRun(id, async (client, row) => {
      if (row.resolution === 'discarded') {
        throw new ConflictException(
          'Dead letter was discarded and cannot be replayed',
        );
      }
      const via = await this.republish(client, row, actorUserId);
      const result = await client.query<DeadLetterRow>(
        `UPDATE event_dead_letters
         SET resolution = 'replayed', resolved_at = NOW(), resolved_by = $2,
             replay_count = replay_count + 1, last_replayed_at = NOW()
         WHERE id = $1
         RETURNING ${SELECT_COLUMNS}`,
        [id, actorUserId],
      );
      await this.audit.record(
        {
          actorUserId,
          action: 'dead_letter.replay',
          entityType: 'event_dead_letter',
          entityId: id,
          payload: {
            topic: row.topic,
            source: row.source,
            eventId: row.original_event_id ?? row.event_id,
            via,
            replayCount: Number(row.replay_count ?? 0) + 1,
            batch,
          },
        },
        client,
      );
      return result.rows[0];
    });
    this.logger.log(
      `Dead letter ${id} replayed to ${preview.topic} by ${actorUserId}`,
    );
    return toSummary(updated);
  }

  async discard(
    id: string,
    actorUserId: string,
    note: unknown,
  ): Promise<DeadLetterSummary> {
    assertUuid(id);
    const trimmed = typeof note === 'string' ? note.trim() : '';
    if (trimmed.length < MIN_NOTE_LENGTH || trimmed.length > MAX_NOTE_LENGTH) {
      throw new BadRequestException(
        `A note of ${MIN_NOTE_LENGTH}-${MAX_NOTE_LENGTH} characters is required to discard an event`,
      );
    }
    const updated = await this.lockAndRun(id, async (client, row) => {
      if (row.resolution === 'discarded') {
        throw new ConflictException('Dead letter is already discarded');
      }
      const result = await client.query<DeadLetterRow>(
        `UPDATE event_dead_letters
         SET resolution = 'discarded', resolved_at = NOW(), resolved_by = $2,
             resolution_note = $3
         WHERE id = $1
         RETURNING ${SELECT_COLUMNS}`,
        [id, actorUserId, trimmed],
      );
      await this.audit.record(
        {
          actorUserId,
          action: 'dead_letter.discard',
          entityType: 'event_dead_letter',
          entityId: id,
          payload: {
            topic: row.topic,
            source: row.source,
            eventId: row.original_event_id ?? row.event_id,
            note: trimmed,
          },
        },
        client,
      );
      return result.rows[0];
    });
    return toSummary(updated);
  }

  async replayBatch(
    ids: unknown,
    actorUserId: string,
  ): Promise<BatchReplayResult[]> {
    if (!Array.isArray(ids) || ids.length === 0) {
      throw new BadRequestException('ids must be a non-empty array');
    }
    const unique = [...new Set(ids.map(String))];
    if (unique.length > MAX_BATCH_REPLAY) {
      throw new BadRequestException(
        `At most ${MAX_BATCH_REPLAY} ids per batch`,
      );
    }
    unique.forEach(assertUuid);
    // Sequential on purpose: keeps the broker/DB load of one click bounded
    // and preserves the operator's order within a partition.
    const results: BatchReplayResult[] = [];
    for (const id of unique) {
      try {
        await this.replay(id, actorUserId, true);
        results.push({ id, ok: true });
      } catch (error) {
        results.push({
          id,
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    return results;
  }

  private async findRow(id: string): Promise<DeadLetterRow> {
    assertUuid(id);
    const result = await this.db.query<DeadLetterRow>(
      `SELECT ${SELECT_COLUMNS} FROM event_dead_letters WHERE id = $1`,
      [id],
    );
    const row = result.rows[0];
    if (!row) throw new NotFoundException('Dead letter not found');
    return row;
  }

  private async lockAndRun<T>(
    id: string,
    work: (client: PoolClient, row: DeadLetterRow) => Promise<T>,
  ): Promise<T> {
    try {
      return await this.tx.execute(async (client) => {
        const locked = await client.query<DeadLetterRow>(
          `SELECT ${SELECT_COLUMNS} FROM event_dead_letters WHERE id = $1 FOR UPDATE NOWAIT`,
          [id],
        );
        const row = locked.rows[0];
        if (!row) throw new NotFoundException('Dead letter not found');
        return work(client, row);
      });
    } catch (error) {
      if ((error as { code?: unknown })?.code === PG_LOCK_NOT_AVAILABLE) {
        throw new ConflictException('Another operator is handling this event');
      }
      throw error;
    }
  }

  private async clearGatewayMarker(row: DeadLetterRow): Promise<void> {
    const parkedByGateway =
      row.source === GATEWAY_CONSUMER_SOURCE ||
      row.origin_service === 'api-gateway';
    const eventId = row.original_event_id ?? row.event_id;
    if (!parkedByGateway || !eventId) return;
    await this.db.query(
      `DELETE FROM processed_events WHERE event_id = $1 AND event_id NOT LIKE 'ai-service:%'`,
      [eventId],
    );
  }

  private async republish(
    client: PoolClient,
    row: DeadLetterRow,
    actorUserId: string,
  ): Promise<'outbox' | 'kafka'> {
    if (row.source === OUTBOX_SOURCE && UUID_RE.test(row.event_id)) {
      const reset = await client.query(
        `UPDATE outbox_events
         SET status = 'pending', retry_count = 0, error_message = NULL,
             next_attempt_at = NOW(), lease_token = NULL
         WHERE id = $1 AND status = 'failed'`,
        [row.event_id],
      );
      if ((reset.rowCount ?? 0) > 0) return 'outbox';
    }
    if (!this.producer) {
      throw new ServiceUnavailableException('Kafka producer unavailable');
    }
    const value = replayValue(row.payload);
    const send = this.producer.send({
      topic: row.topic,
      messages: [
        {
          key: row.message_key ?? row.aggregate_id ?? null,
          value,
          headers: replayHeaders(row, actorUserId),
        },
      ],
    });
    try {
      await withTimeout(send, REPLAY_PUBLISH_TIMEOUT_MS, 'DLQ replay publish');
    } catch (error) {
      throw new ServiceUnavailableException(
        `Could not publish to ${row.topic}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    return 'kafka';
  }
}

function assertUuid(id: string): void {
  if (!UUID_RE.test(id))
    throw new BadRequestException('Invalid dead letter id');
}
