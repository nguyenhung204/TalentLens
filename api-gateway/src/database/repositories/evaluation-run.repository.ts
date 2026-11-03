import { Injectable } from '@nestjs/common';
import { PoolClient } from 'pg';
import { BaseRepository } from '../base.repository';

export interface ReEvaluationRunRow {
  run_id: string;
  status: string;
  started_at: Date | null;
  completed_at: Date | null;
  error_message: string | null;
  requested_by: string | null;
}

/**
 * Persistence boundary for evaluation_runs lifecycle (re-evaluation runs).
 */
@Injectable()
export class EvaluationRunRepository extends BaseRepository {
  /** Fail still-running runs by id (shutdown). */
  async failRunningByIds(ids: string[]): Promise<void> {
    await this.query(
      `UPDATE evaluation_runs
         SET status = 'failed', completed_at = NOW(),
             error_message = 'Gateway restarted during re-evaluation'
         WHERE id = ANY($1::uuid[]) AND status = 'running'`,
      [ids],
    );
  }

  /** Fail runs that died with their pod (running longer than the window). */
  async failStaleRunning(
    client: PoolClient,
    sessionId: string,
    staleMinutes: number,
  ): Promise<void> {
    await this.queryWith(
      client,
      `UPDATE evaluation_runs
         SET status = 'failed', completed_at = NOW(),
             error_message = COALESCE(error_message, 'Timed out (stale run)')
         WHERE session_id = $1 AND status = 'running'
           AND started_at < NOW() - ($2 || ' minutes')::interval`,
      [sessionId, String(staleMinutes)],
    );
  }

  async hasRunning(client: PoolClient, sessionId: string): Promise<boolean> {
    const running = await this.queryWith(
      client,
      `SELECT 1 FROM evaluation_runs WHERE session_id = $1 AND status = 'running'`,
      [sessionId],
    );
    return (running.rowCount ?? 0) > 0;
  }

  /** May throw a pg unique violation (23505) when a run is already running. */
  async insertReEvaluationRun(
    client: PoolClient,
    sessionId: string,
    requestedBy: string,
  ): Promise<{ id: string; started_at: Date }> {
    const inserted = await this.queryWith<{ id: string; started_at: Date }>(
      client,
      `INSERT INTO evaluation_runs
             (session_id, status, started_at, run_trigger, requested_by)
           VALUES ($1, 'running', NOW(), 're_evaluation', $2)
           RETURNING id, started_at`,
      [sessionId, requestedBy],
    );
    return inserted.rows[0];
  }

  async markCompleted(client: PoolClient, runId: string): Promise<void> {
    await this.queryWith(
      client,
      `UPDATE evaluation_runs
         SET status = 'completed', completed_at = NOW(), error_message = NULL
         WHERE id = $1`,
      [runId],
    );
  }

  async markFailed(
    client: PoolClient,
    runId: string,
    message: string,
  ): Promise<void> {
    await this.queryWith(
      client,
      `UPDATE evaluation_runs
           SET status = 'failed', completed_at = NOW(), error_message = $2
           WHERE id = $1`,
      [runId, message],
    );
  }

  /** Newest re-evaluation run for a session, with the requester email. */
  async findLatestReEvaluation(
    sessionId: string,
  ): Promise<ReEvaluationRunRow | null> {
    return this.queryOne<ReEvaluationRunRow>(
      `SELECT r.id AS run_id, r.status, r.started_at, r.completed_at,
                r.error_message, u.email AS requested_by
         FROM evaluation_runs r
         LEFT JOIN users u ON u.id = r.requested_by
         WHERE r.session_id = $1 AND r.run_trigger = 're_evaluation'
         ORDER BY r.created_at DESC
         LIMIT 1`,
      [sessionId],
    );
  }
}
