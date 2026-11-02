import { Injectable } from '@nestjs/common';
import { PoolClient } from 'pg';
import { BaseRepository } from '../base.repository';
import type { SessionRow } from './session.repository';

/** Session states that hold a live seat (see 06-interview-proctoring-evaluation.sql). */
export const LIVE_SESSION_STATUSES = ['starting', 'interviewing', 'paused'];

/**
 * 'starting' always holds a seat: the row has no live timestamp yet
 * (started_at is the invite/session anchor, set elsewhere and kept on
 * retry), and stuck rows are reconciled by workflow-start recovery instead
 * of aging out. Only these states are subject to the abandoned-seat age cap.
 */
const AGED_LIVE_SESSION_STATUSES = LIVE_SESSION_STATUSES.filter(
  (status) => status !== 'starting',
);

/** Persistence boundary for live-interview seat accounting and admission. */
@Injectable()
export class LiveSessionRepository extends BaseRepository {
  /** Transaction-scoped advisory lock serialising the admission section. */
  async acquireAdmissionLock(
    client: PoolClient,
    lockKey: number,
  ): Promise<void> {
    await this.queryWith(client, 'SELECT pg_advisory_xact_lock($1)', [lockKey]);
  }

  /**
   * Sessions holding a live seat: every 'starting' row plus
   * interviewing/paused rows younger than the abandoned-seat age cap.
   * Runs on `client` when given (admission transaction), else on the pool.
   */
  async countLive(
    maxAgeMinutes: number,
    options: { excludeSessionId?: string; client?: PoolClient } = {},
  ): Promise<number> {
    const sql = `SELECT COUNT(*)::int AS live
     FROM interview_sessions
     WHERE ($2::uuid IS NULL OR id <> $2::uuid)
       AND (
         status = 'starting'
         OR (
           status = ANY($1::text[])
           AND COALESCE(started_at, created_at) > NOW() - make_interval(mins => $3)
         )
       )`;
    const values = [
      AGED_LIVE_SESSION_STATUSES,
      options.excludeSessionId ?? null,
      maxAgeMinutes,
    ];
    const counted = options.client
      ? await this.queryWith<{ live: number | string }>(
          options.client,
          sql,
          values,
        )
      : await this.query<{ live: number | string }>(sql, values);
    return Number(counted.rows[0]?.live ?? 0);
  }

  /** Guarded created/system_failed -> starting; null when the transition lost a race. */
  async beginStart(
    client: PoolClient,
    sessionId: string,
    userId: string,
  ): Promise<SessionRow | null> {
    return this.queryOneWith<SessionRow>(
      client,
      `UPDATE interview_sessions
         SET status = 'starting'
         WHERE id = $1
           AND user_id = $2
           AND status IN ('created', 'system_failed')
         RETURNING *`,
      [sessionId, userId],
    );
  }
}
