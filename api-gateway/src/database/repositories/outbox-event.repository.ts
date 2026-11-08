import { Injectable } from '@nestjs/common';
import { PoolClient } from 'pg';
import { BaseRepository } from '../base.repository';
import type {
  OutboxEvent,
  PublishEventParams,
} from '../types/outbox-event.types';

/** Transaction handle the outbox insert participates in (a pg client). */
export type OutboxWriteClient = PoolClient;

/** An outbox row claimed by a relay, carrying the lease that guards its outcome. */
export type ClaimedOutboxEvent = OutboxEvent & { lease_token: string };

/** Admin outbox list row (no payload; error message cut to 500 chars). */
export interface OutboxAdminRow {
  id: string;
  topic: string;
  event_type: string;
  aggregate_type: string;
  aggregate_id: string;
  status: OutboxEvent['status'];
  retry_count: number;
  error_message: string | null;
  created_at: Date;
  next_attempt_at: Date | null;
}

export interface OutboxAdminFilter {
  status: 'pending' | 'failed';
  topic?: string;
}

const ADMIN_COLUMNS = `id, topic, event_type, aggregate_type, aggregate_id, status,
  retry_count, LEFT(error_message, 500) AS error_message, created_at, next_attempt_at`;

export interface OutboxBacklog {
  pending: string;
  failed: string;
  oldest: Date | string | null;
}

/** Persistence boundary for the transactional outbox (outbox_events). */
@Injectable()
export class OutboxEventRepository extends BaseRepository {
  /** Insert an event inside the caller's transaction; returns its id. */
  async insert(
    client: PoolClient,
    params: PublishEventParams,
  ): Promise<string> {
    const { aggregateType, aggregateId, eventType, topic, payload } = params;
    const result = await this.queryWith<{ id: string }>(
      client,
      `INSERT INTO outbox_events (aggregate_type, aggregate_id, event_type, topic, payload)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id`,
      [aggregateType, aggregateId, eventType, topic, JSON.stringify(payload)],
    );
    return result.rows[0].id;
  }

  /**
   * Autocommit lease claim: one UPDATE ... FROM (SELECT ... FOR UPDATE SKIP
   * LOCKED) pushes next_attempt_at forward and stamps the lease token.
   * Rows come back in arbitrary order (with `due_at` for the caller to sort).
   */
  async claimBatch(
    batchSize: number,
    leaseToken: string,
    leaseSeconds: number,
  ): Promise<Array<ClaimedOutboxEvent & { due_at: Date }>> {
    const result = await this.query<ClaimedOutboxEvent & { due_at: Date }>(
      `WITH claimable AS (
         SELECT id, next_attempt_at AS due_at
         FROM outbox_events
         WHERE status = 'pending'
           AND next_attempt_at <= NOW()
         ORDER BY next_attempt_at ASC, created_at ASC
         LIMIT $1
         FOR UPDATE SKIP LOCKED
       )
       UPDATE outbox_events o
       SET lease_token = $2,
           next_attempt_at = NOW() + ($3 * INTERVAL '1 second')
       FROM claimable
       WHERE o.id = claimable.id
       RETURNING o.id, o.aggregate_type, o.aggregate_id, o.event_type, o.topic,
                 o.payload, o.status, o.created_at, o.processed_at,
                 o.retry_count, o.error_message, o.next_attempt_at,
                 o.lease_token, claimable.due_at`,
      [batchSize, leaseToken, leaseSeconds],
    );
    return result?.rows ?? [];
  }

  /** Mark published rows processed, guarded by the lease token. */
  async markProcessed(ids: string[], leaseToken: string): Promise<void> {
    await this.query(
      `UPDATE outbox_events
       SET status = 'processed', processed_at = NOW(), lease_token = NULL
       WHERE id = ANY($1::uuid[]) AND lease_token = $2`,
      [ids, leaseToken],
    );
  }

  /** Release the lease and retry after `delayMs`, recording the failure. */
  async scheduleRetry(
    id: string,
    leaseToken: string,
    retryCount: number,
    errorMessage: string,
    delayMs: number,
  ): Promise<void> {
    await this.query(
      `UPDATE outbox_events
         SET retry_count = $1, error_message = $2,
             next_attempt_at = NOW() + ($3 * INTERVAL '1 millisecond'),
             lease_token = NULL
         WHERE id = $4 AND lease_token = $5`,
      [retryCount, errorMessage, delayMs, id, leaseToken],
    );
  }

  /** Permanently fail a leased row; returns the number of rows updated. */
  async markFailed(
    client: PoolClient,
    id: string,
    leaseToken: string,
    retryCount: number,
    errorMessage: string,
  ): Promise<number> {
    const updated = await this.queryWith(
      client,
      `UPDATE outbox_events
           SET status = 'failed', retry_count = $1, error_message = $2,
               lease_token = NULL
           WHERE id = $3 AND lease_token = $4`,
      [retryCount, errorMessage, id, leaseToken],
    );
    return updated?.rowCount ?? 0;
  }

  /** Operator replay: put a failed row back to pending; returns rows updated. */
  async resetFailedToPending(client: PoolClient, id: string): Promise<number> {
    const reset = await this.queryWith(
      client,
      `UPDATE outbox_events
         SET status = 'pending', retry_count = 0, error_message = NULL,
             next_attempt_at = NOW(), lease_token = NULL
         WHERE id = $1 AND status = 'failed'`,
      [id],
    );
    return reset.rowCount ?? 0;
  }

  /** Pending/failed counts and the oldest pending row (ops status). */
  async backlog(): Promise<OutboxBacklog | undefined> {
    const result = await this.query<OutboxBacklog>(
      `SELECT COUNT(*) FILTER (WHERE status = 'pending')::text AS pending,
              COUNT(*) FILTER (WHERE status = 'failed')::text AS failed,
              MIN(created_at) FILTER (WHERE status = 'pending') AS oldest
       FROM outbox_events
       WHERE status IN ('pending', 'failed')`,
    );
    return result.rows[0];
  }

  /** Admin console list (E3): newest first, total kept past the last page. */
  async listAdmin(
    filter: OutboxAdminFilter,
    page: { limit: number; offset: number },
  ): Promise<{ rows: OutboxAdminRow[]; total: number }> {
    const result = await this.query<
      Partial<OutboxAdminRow> & { total: number }
    >(
      `WITH filtered AS (
         SELECT ${ADMIN_COLUMNS} FROM outbox_events
          WHERE status = $1 AND ($2::text IS NULL OR topic = $2))
       SELECT f.*, t.total
         FROM (SELECT COUNT(*)::int AS total FROM filtered) t
         LEFT JOIN LATERAL (
           SELECT * FROM filtered ORDER BY created_at DESC, id DESC
            LIMIT $3 OFFSET $4
         ) f ON TRUE
        ORDER BY f.created_at DESC, f.id DESC`,
      [filter.status, filter.topic ?? null, page.limit, page.offset],
    );
    const total = Number(result.rows[0]?.total ?? 0);
    // A page past the end yields one all-NULL row that still carries `total`.
    const rows = result.rows.filter((row) => row.id) as OutboxAdminRow[];
    return { rows, total };
  }

  /** Admin console detail (E4): list columns + payload (caller redacts). */
  findAdminById(
    id: string,
  ): Promise<(OutboxAdminRow & { payload: unknown }) | null> {
    return this.queryOne<OutboxAdminRow & { payload: unknown }>(
      `SELECT ${ADMIN_COLUMNS}, payload FROM outbox_events WHERE id = $1`,
      [id],
    );
  }
}
