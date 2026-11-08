import { Injectable } from '@nestjs/common';
import { PoolClient } from 'pg';
import { BaseRepository } from '../base.repository';
import type { DeadLetterRow } from '../types/dead-letter.types';

const SELECT_COLUMNS = `id, source, event_id, topic, aggregate_type, aggregate_id,
  event_type, payload, error_message, retry_count, failed_at, resolved_at,
  resolution, resolved_by, resolution_note, replay_count, last_replayed_at,
  origin_service, original_event_id, message_key, headers`;

export interface DeadLetterListQuery {
  /** 'open' | 'replayed' | 'discarded' | 'all' */
  status: string;
  topic?: string;
  source?: string;
  /** Already LIKE-escaped, wrapped pattern (e.g. `%abc%`). */
  searchPattern?: string;
  limit: number;
  offset: number;
}

export interface DeadLetterListResult {
  rows: DeadLetterRow[];
  total: number;
  topics: string[];
}

export interface ArchiveKafkaDeadLetterInput {
  source: string;
  eventId: string;
  topic: string;
  aggregateId: string | null;
  eventType: string | null;
  /** Raw record value, already JSON-encoded as a string. */
  payloadJson: string;
  errorMessage: string;
  retryCount: number;
  failedAtIso: string;
  originService: string | null;
  originalEventId: string | null;
  messageKey: string | null;
  headersJson: string;
}

export interface OutboxDeadLetterInput {
  source: string;
  eventId: string;
  topic: string;
  aggregateType: string;
  aggregateId: string;
  eventType: string;
  payloadJson: string;
  errorMessage: string;
  retryCount: number;
}

export interface ConsumerDeadLetterInput {
  source: string;
  eventId: string;
  topic: string;
  payloadJson: string;
  errorMessage: string;
  retryCount: number;
}

/** Persistence boundary for event_dead_letters (parked events). */
@Injectable()
export class DeadLetterRepository extends BaseRepository {
  async list(query: DeadLetterListQuery): Promise<DeadLetterListResult> {
    const where: string[] = [];
    const values: unknown[] = [];
    const add = (clause: (p: string) => string, value: unknown) => {
      values.push(value);
      where.push(clause(`$${values.length}`));
    };
    if (query.status === 'open') where.push('resolution IS NULL');
    else if (query.status !== 'all') {
      add((p) => `resolution = ${p}`, query.status);
    }
    if (query.topic) add((p) => `topic = ${p}`, query.topic);
    if (query.source) {
      add((p) => `(source = ${p} OR origin_service = ${p})`, query.source);
    }
    if (query.searchPattern) {
      add(
        (p) =>
          `(event_id ILIKE ${p} OR original_event_id ILIKE ${p} OR aggregate_id ILIKE ${p} OR error_message ILIKE ${p})`,
        query.searchPattern,
      );
    }
    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';

    const [rows, count, topics] = await Promise.all([
      this.query<DeadLetterRow>(
        `SELECT ${SELECT_COLUMNS} FROM event_dead_letters ${whereSql}
         ORDER BY failed_at DESC, id DESC
         LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
        [...values, query.limit, query.offset],
      ),
      this.query<{ total: string }>(
        `SELECT COUNT(*)::text AS total FROM event_dead_letters ${whereSql}`,
        values,
      ),
      this.query<{ topic: string }>(
        'SELECT DISTINCT topic FROM event_dead_letters ORDER BY topic LIMIT 200',
      ),
    ]);
    return {
      rows: rows.rows,
      total: Number(count.rows[0]?.total ?? 0),
      topics: topics.rows.map((r) => r.topic),
    };
  }

  async findById(id: string): Promise<DeadLetterRow | null> {
    return this.queryOne<DeadLetterRow>(
      `SELECT ${SELECT_COLUMNS} FROM event_dead_letters WHERE id = $1`,
      [id],
    );
  }

  /** Row lock for an operator action; throws pg 55P03 when another holds it. */
  async lockByIdNoWait(
    client: PoolClient,
    id: string,
  ): Promise<DeadLetterRow | null> {
    return this.queryOneWith<DeadLetterRow>(
      client,
      `SELECT ${SELECT_COLUMNS} FROM event_dead_letters WHERE id = $1 FOR UPDATE NOWAIT`,
      [id],
    );
  }

  async markReplayed(
    client: PoolClient,
    id: string,
    actorUserId: string,
  ): Promise<DeadLetterRow | undefined> {
    const result = await this.queryWith<DeadLetterRow>(
      client,
      `UPDATE event_dead_letters
         SET resolution = 'replayed', resolved_at = NOW(), resolved_by = $2,
             replay_count = replay_count + 1, last_replayed_at = NOW()
         WHERE id = $1
         RETURNING ${SELECT_COLUMNS}`,
      [id, actorUserId],
    );
    return result.rows[0];
  }

  async markDiscarded(
    client: PoolClient,
    id: string,
    actorUserId: string,
    note: string,
  ): Promise<DeadLetterRow | undefined> {
    const result = await this.queryWith<DeadLetterRow>(
      client,
      `UPDATE event_dead_letters
         SET resolution = 'discarded', resolved_at = NOW(), resolved_by = $2,
             resolution_note = $3
         WHERE id = $1
         RETURNING ${SELECT_COLUMNS}`,
      [id, actorUserId, note],
    );
    return result.rows[0];
  }

  /** Archive one `<topic>.dlq` record; a redelivery is ignored (ON CONFLICT DO NOTHING). */
  async archiveKafkaRecord(input: ArchiveKafkaDeadLetterInput): Promise<void> {
    await this.query(
      `INSERT INTO event_dead_letters (
         source, event_id, topic, aggregate_id, event_type, payload,
         error_message, retry_count, failed_at, origin_service,
         original_event_id, message_key, headers
       ) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9, $10, $11, $12, $13::jsonb)
       ON CONFLICT (source, event_id) DO NOTHING`,
      [
        input.source,
        input.eventId,
        input.topic,
        input.aggregateId,
        input.eventType,
        input.payloadJson,
        input.errorMessage,
        input.retryCount,
        input.failedAtIso,
        input.originService,
        input.originalEventId,
        input.messageKey,
        input.headersJson,
      ],
    );
  }

  /** Park an exhausted outbox event inside the caller's transaction. */
  async upsertOutboxFailure(
    client: PoolClient,
    input: OutboxDeadLetterInput,
  ): Promise<void> {
    await this.queryWith(
      client,
      `INSERT INTO event_dead_letters (
               source, event_id, topic, aggregate_type, aggregate_id, event_type,
               payload, error_message, retry_count
             ) VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9)
             ON CONFLICT (source, event_id) DO UPDATE SET
               error_message = EXCLUDED.error_message,
               retry_count = EXCLUDED.retry_count,
               failed_at = NOW()`,
      [
        input.source,
        input.eventId,
        input.topic,
        input.aggregateType,
        input.aggregateId,
        input.eventType,
        input.payloadJson,
        input.errorMessage,
        input.retryCount,
      ],
    );
  }

  /** Park a message the gateway consumer could not publish to its DLQ topic. */
  async upsertConsumerFailure(input: ConsumerDeadLetterInput): Promise<void> {
    await this.query(
      `INSERT INTO event_dead_letters
         (source, event_id, topic, payload, error_message, retry_count)
       VALUES ($1, $2, $3, $4::jsonb, $5, $6)
       ON CONFLICT (source, event_id) DO UPDATE SET
         error_message = EXCLUDED.error_message,
         retry_count = EXCLUDED.retry_count,
         failed_at = NOW()`,
      [
        input.source,
        input.eventId,
        input.topic,
        input.payloadJson,
        input.errorMessage,
        input.retryCount,
      ],
    );
  }

  /** Unresolved dead letters per topic, busiest first (ops status). */
  async countOpenByTopic(): Promise<Array<{ topic: string; count: string }>> {
    const result = await this.query<{ topic: string; count: string }>(
      `SELECT topic, COUNT(*)::text AS count FROM event_dead_letters
       WHERE resolution IS NULL GROUP BY topic ORDER BY COUNT(*) DESC`,
    );
    return result.rows;
  }

  /** Open (unresolved) dead letter parked for one source event, if any. */
  async findOpenBySourceEvent(
    source: string,
    eventId: string,
  ): Promise<{ id: string } | null> {
    return this.queryOne<{ id: string }>(
      `SELECT id FROM event_dead_letters
        WHERE source = $1 AND event_id = $2 AND resolution IS NULL
        LIMIT 1`,
      [source, eventId],
    );
  }
}
