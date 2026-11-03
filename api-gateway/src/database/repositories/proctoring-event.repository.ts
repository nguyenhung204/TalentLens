import { Injectable } from '@nestjs/common';
import { PoolClient } from 'pg';
import { BaseRepository } from '../base.repository';

/** A validated client proctoring event ready to be persisted. */
export interface ProctoringEventWrite {
  clientEventId: string;
  type: string;
  severity: string;
  startedAtMs: number;
  endedAtMs: number | null;
  durationMs: number | null;
  occurredAt: string;
  questionIndex: number | null;
  evidenceObjectKey: string | null;
  meta: Record<string, unknown>;
}

export interface ProctoringEventDbRow {
  id: string;
  source: string;
  type: string;
  severity: string;
  started_at_ms: number | null;
  ended_at_ms: number | null;
  duration_ms: number | null;
  occurred_at: Date | string;
  question_index: number | null;
  evidence_object_key: string | null;
  meta: Record<string, unknown> | null;
}

const UPSERT_COLUMNS = 11;

/** Persistence boundary for the proctoring_events table. */
@Injectable()
export class ProctoringEventRepository extends BaseRepository {
  /** Rows touched in the last 10 s and the all-time row count for a session. */
  async getSessionStats(
    sessionId: string,
  ): Promise<{ recent: number; total: number }> {
    const row = await this.queryOne<{ recent: number; total: number }>(
      `SELECT COUNT(*) FILTER (WHERE updated_at > NOW() - INTERVAL '10 seconds')::int AS recent,
              COUNT(*)::int AS total
       FROM proctoring_events WHERE session_id = $1`,
      [sessionId],
    );
    return {
      recent: Number(row?.recent ?? 0),
      total: Number(row?.total ?? 0),
    };
  }

  /** Subset of the given client event ids already stored for the session. */
  async findExistingClientEventIds(
    sessionId: string,
    clientEventIds: string[],
  ): Promise<string[]> {
    const result = await this.query<{ client_event_id: string }>(
      `SELECT client_event_id FROM proctoring_events
       WHERE session_id = $1 AND client_event_id = ANY($2::text[])`,
      [sessionId, clientEventIds],
    );
    return result.rows.map((row) => row.client_event_id);
  }

  /** Events on the recording timeline for HR review. Rejects if unreadable. */
  async listForReview(
    sessionId: string,
    limit: number,
  ): Promise<ProctoringEventDbRow[]> {
    const result = await this.query<ProctoringEventDbRow>(
      `SELECT id, source, type, severity, started_at_ms, ended_at_ms,
                duration_ms, occurred_at, question_index, evidence_object_key, meta
         FROM proctoring_events
         WHERE session_id = $1
         ORDER BY started_at_ms ASC NULLS LAST, occurred_at ASC
         LIMIT ${Math.floor(limit)}`,
      [sessionId],
    );
    return result.rows;
  }

  /**
   * Idempotent batch upsert on (session_id, client_event_id). The WHERE keeps
   * a client from rewriting a server event or changing an episode's type;
   * start offsets are immutable once recorded.
   */
  async upsertClientEvents(
    client: PoolClient,
    sessionId: string,
    events: ProctoringEventWrite[],
  ): Promise<void> {
    const { sql, params } = buildUpsert(sessionId, events);
    await this.queryWith(client, sql, params);
  }
}

function buildUpsert(
  sessionId: string,
  events: ProctoringEventWrite[],
): { sql: string; params: unknown[] } {
  const params: unknown[] = [sessionId];
  const tuples = events.map((event, i) => {
    const base = 2 + i * UPSERT_COLUMNS;
    params.push(
      event.clientEventId,
      event.type,
      event.severity,
      event.startedAtMs,
      event.endedAtMs,
      event.durationMs,
      event.occurredAt,
      event.questionIndex,
      event.evidenceObjectKey,
      JSON.stringify(event.meta),
      'client',
    );
    const p = (offset: number) => `$${base + offset}`;
    return `($1, ${p(0)}, ${p(10)}, ${p(1)}, ${p(2)}, ${p(3)}, ${p(4)}, ${p(5)}, ${p(6)}::timestamptz, ${p(7)}, ${p(8)}, ${p(9)}::jsonb)`;
  });
  const sql = `INSERT INTO proctoring_events
      (session_id, client_event_id, source, type, severity, started_at_ms,
       ended_at_ms, duration_ms, occurred_at, question_index,
       evidence_object_key, meta)
    VALUES ${tuples.join(', ')}
    ON CONFLICT (session_id, client_event_id) DO UPDATE SET
      ended_at_ms = COALESCE(EXCLUDED.ended_at_ms, proctoring_events.ended_at_ms),
      duration_ms = COALESCE(EXCLUDED.duration_ms, proctoring_events.duration_ms),
      evidence_object_key = COALESCE(EXCLUDED.evidence_object_key, proctoring_events.evidence_object_key),
      meta = proctoring_events.meta || EXCLUDED.meta,
      updated_at = NOW()
    WHERE proctoring_events.source = 'client'
      AND proctoring_events.type = EXCLUDED.type`;
  return { sql, params };
}
