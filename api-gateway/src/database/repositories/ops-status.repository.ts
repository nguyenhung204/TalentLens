import { Injectable } from '@nestjs/common';
import { BaseRepository } from '../base.repository';

export interface WorkerHeartbeatRow {
  worker_name: string;
  host: string | null;
  last_seen_at: Date | string;
  age_seconds: number | string;
}

export interface WorkerHeartbeatDetailRow extends WorkerHeartbeatRow {
  meta: unknown;
}

export interface PipelineCountsRow {
  evaluating: string;
  evaluation_failed: string;
  integrity_missing: string;
}

/** Read-only aggregates behind the admin "Tổng quan hệ thống" snapshot. */
@Injectable()
export class OpsStatusRepository extends BaseRepository {
  /** Age is computed by PostgreSQL so gateway/DB clock skew cannot fake it. */
  async findWorkerHeartbeats(
    workerNames: string[],
  ): Promise<WorkerHeartbeatRow[]> {
    const result = await this.query<WorkerHeartbeatRow>(
      `SELECT worker_name, host, last_seen_at,
              EXTRACT(EPOCH FROM (NOW() - last_seen_at))::float8 AS age_seconds
       FROM worker_heartbeats
       WHERE worker_name = ANY($1::text[])`,
      [workerNames],
    );
    return result.rows;
  }

  /** Every worker_heartbeats row (admin workers list), age from PostgreSQL. */
  async listAllWorkerHeartbeats(): Promise<WorkerHeartbeatDetailRow[]> {
    const result = await this.query<WorkerHeartbeatDetailRow>(
      `SELECT worker_name, host, last_seen_at, meta,
              EXTRACT(EPOCH FROM (NOW() - last_seen_at))::float8 AS age_seconds
       FROM worker_heartbeats
       ORDER BY worker_name`,
    );
    return result.rows;
  }

  /** Every mail_worker_heartbeats row, mapped onto the same shape. */
  async listMailWorkerHeartbeats(): Promise<WorkerHeartbeatDetailRow[]> {
    const result = await this.query<WorkerHeartbeatDetailRow>(
      `SELECT worker_id AS worker_name, NULL::text AS host, last_seen_at,
              metadata AS meta,
              EXTRACT(EPOCH FROM (NOW() - last_seen_at))::float8 AS age_seconds
       FROM mail_worker_heartbeats
       ORDER BY worker_id`,
    );
    return result.rows;
  }

  async countRichMediaJobsByStatus(): Promise<
    Array<{ status: string; count: string }>
  > {
    const result = await this.query<{ status: string; count: string }>(
      `SELECT status, COUNT(*)::text AS count FROM rich_media_jobs GROUP BY status`,
    );
    return result.rows;
  }

  /** Evaluation / integrity pipeline health over the last 24 hours. */
  async pipelineCounts24h(
    integrityGraceMinutes: number,
  ): Promise<PipelineCountsRow | undefined> {
    const result = await this.query<PipelineCountsRow>(
      `SELECT
         COUNT(*) FILTER (WHERE s.status = 'evaluating')::text AS evaluating,
         COUNT(*) FILTER (WHERE s.status = 'evaluation_failed')::text AS evaluation_failed,
         COUNT(*) FILTER (
           WHERE s.status IN ('completed', 'evaluating', 'evaluation_failed')
             AND COALESCE(s.completed_at, s.created_at) < NOW() - ($1 * INTERVAL '1 minute')
             AND NOT EXISTS (SELECT 1 FROM integrity_reports ir WHERE ir.session_id = s.id)
         )::text AS integrity_missing
       FROM interview_sessions s
       WHERE COALESCE(s.completed_at, s.created_at) > NOW() - INTERVAL '24 hours'`,
      [integrityGraceMinutes],
    );
    return result.rows[0];
  }
}
