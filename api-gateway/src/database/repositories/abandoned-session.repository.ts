import { Injectable } from '@nestjs/common';
import { PoolClient } from 'pg';
import { BaseRepository } from '../base.repository';

/** Candidate activity: newest of the explicit marker and lifecycle stamps. */
const LAST_ACTIVITY_SQL = `GREATEST(s.last_activity_at, s.paused_at, s.started_at, s.created_at)`;

export interface StaleSessionRow {
  id: string;
  status: string;
  organization_id: string | null;
  idle_minutes: number;
  answered: number;
}

export interface FailedCloseoutRow {
  id: string;
  organization_id: string | null;
}

/** Persistence boundary for the abandoned-interview reaper. */
@Injectable()
export class AbandonedSessionRepository extends BaseRepository {
  /**
   * Claim sessions nobody touched for too long. Row-locked with
   * FOR UPDATE OF s SKIP LOCKED so concurrent reapers never double-close.
   * Must run inside the caller's transaction.
   */
  async claimStale(
    client: PoolClient,
    pausedAfterMinutes: number,
    interviewingAfterMinutes: number,
    limit: number,
  ): Promise<StaleSessionRow[]> {
    const result = await this.queryWith<StaleSessionRow>(
      client,
      `SELECT s.id, s.status, c.organization_id,
                FLOOR(EXTRACT(EPOCH FROM (NOW() - ${LAST_ACTIVITY_SQL})) / 60)::int AS idle_minutes,
                (
                  (SELECT COUNT(*) FROM interview_qa qa
                   WHERE qa.session_id = s.id
                     AND NULLIF(BTRIM(qa.answer_text), '') IS NOT NULL)
                  + (SELECT COUNT(*) FROM interview_answer_submissions sub
                     WHERE sub.session_id = s.id
                       AND sub.status IN ('pending', 'delivering', 'retry_wait', 'signaled'))
                )::int AS answered
         FROM interview_sessions s
         LEFT JOIN campaigns c ON c.id = s.campaign_id
         WHERE (s.status = 'paused'
                AND ${LAST_ACTIVITY_SQL} < NOW() - make_interval(mins => $1))
            OR (s.status = 'interviewing'
                AND ${LAST_ACTIVITY_SQL} < NOW() - make_interval(mins => $2))
         ORDER BY ${LAST_ACTIVITY_SQL} ASC
         LIMIT $3
         FOR UPDATE OF s SKIP LOCKED`,
      [pausedAfterMinutes, interviewingAfterMinutes, limit],
    );
    return result.rows;
  }

  /** interviewing/paused -> awaiting_media (normal closeout); returns rows updated. */
  async markAwaitingMedia(
    client: PoolClient,
    sessionId: string,
    reason: string,
  ): Promise<number> {
    const updated = await this.queryWith(
      client,
      `UPDATE interview_sessions
               SET status = 'awaiting_media',
                   last_interrupt_reason = $2,
                   last_activity_at = NOW()
               WHERE id = $1 AND status IN ('interviewing', 'paused')`,
      [sessionId, reason],
    );
    return updated.rowCount ?? 0;
  }

  /** interviewing/paused -> forfeited (no answers); returns rows updated. */
  async markForfeited(
    client: PoolClient,
    sessionId: string,
    reason: string,
  ): Promise<number> {
    const updated = await this.queryWith(
      client,
      `UPDATE interview_sessions
               SET status = 'forfeited',
                   completed_at = COALESCE(completed_at, NOW()),
                   last_interrupt_reason = $2,
                   last_activity_at = NOW()
               WHERE id = $1 AND status IN ('interviewing', 'paused')`,
      [sessionId, reason],
    );
    return updated.rowCount ?? 0;
  }

  /** awaiting_media -> evaluation_failed for one reaped session. */
  async failCloseoutForSession(
    client: PoolClient,
    marker: string,
    sessionId: string,
  ): Promise<FailedCloseoutRow[]> {
    const updated = await this.queryWith<FailedCloseoutRow>(
      client,
      `UPDATE interview_sessions s
         SET status = 'evaluation_failed',
             completed_at = COALESCE(s.completed_at, NOW())
         WHERE s.id = $2
           AND s.status = 'awaiting_media'
           AND s.last_interrupt_reason = $1
         RETURNING s.id,
           (SELECT c.organization_id FROM campaigns c
            WHERE c.id = s.campaign_id) AS organization_id`,
      [marker, sessionId],
    );
    return updated.rows;
  }

  /**
   * awaiting_media -> evaluation_failed for reaped closeouts idle past the
   * grace period (up to `limit`, SKIP LOCKED against concurrent reapers).
   */
  async failStaleCloseouts(
    client: PoolClient,
    marker: string,
    graceMinutes: number,
    limit: number,
  ): Promise<FailedCloseoutRow[]> {
    const updated = await this.queryWith<FailedCloseoutRow>(
      client,
      `UPDATE interview_sessions s
         SET status = 'evaluation_failed',
             completed_at = COALESCE(s.completed_at, NOW())
         WHERE s.id IN (
         SELECT id FROM interview_sessions
         WHERE status = 'awaiting_media'
           AND last_interrupt_reason = $1
           AND last_activity_at < NOW() - make_interval(mins => $2)
         ORDER BY last_activity_at ASC
         LIMIT $3
         FOR UPDATE SKIP LOCKED
       )
           AND s.status = 'awaiting_media'
           AND s.last_interrupt_reason = $1
         RETURNING s.id,
           (SELECT c.organization_id FROM campaigns c
            WHERE c.id = s.campaign_id) AS organization_id`,
      [marker, graceMinutes, limit],
    );
    return updated.rows;
  }
}
