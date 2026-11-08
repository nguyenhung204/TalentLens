import { Injectable } from '@nestjs/common';
import { BaseRepository } from '../base.repository';

export interface ExpiredMediaRow {
  id: string;
  minio_path: string;
  /** Postgres text rendering of timestamptz (full microsecond precision). */
  created_at: string;
}

export interface ExpiredMediaCursor {
  createdAt: string;
  id: string;
}

export type MaintenanceRunStatus = 'running' | 'succeeded' | 'failed';

/** One row of maintenance_job_runs (latest run of a job; migration 55). */
export interface MaintenanceJobRunRow {
  job_name: string;
  status: MaintenanceRunStatus;
  host: string | null;
  started_at: Date;
  finished_at: Date | null;
  summary: Record<string, unknown>;
  error: string | null;
}

export interface MaintenanceRunFinish {
  status: Exclude<MaintenanceRunStatus, 'running'>;
  summary?: Record<string, unknown>;
  error?: string | null;
}

/** Media past its retention window: consent override, else default days. */
const EXPIRED_MEDIA_FROM = `FROM interview_media AS media
       LEFT JOIN LATERAL (
         SELECT MIN(retention_days) AS retention_days
         FROM consents
         WHERE session_id = media.session_id
       ) AS consent ON TRUE
       WHERE media.created_at < NOW() - (
         GREATEST(1, COALESCE(consent.retention_days, $1)) || ' days'
       )::interval`;

/** Persistence boundary for the interview-media retention purge. */
@Injectable()
export class RetentionRepository extends BaseRepository {
  /**
   * Run `work` while holding a session-level Postgres advisory lock on a
   * dedicated connection (held for the whole run, so only one replica works).
   * Returns `{ acquired: false }` without running `work` when another holder
   * has the lock. The lock and connection are always released.
   */
  async withAdvisoryLock<T>(
    lockName: string,
    work: () => Promise<T>,
    onUnlockError: (error: unknown) => void,
  ): Promise<{ acquired: true; result: T } | { acquired: false }> {
    const lockClient = await this.db.getClient();
    let locked = false;
    try {
      const lock = await lockClient.query<{ locked: boolean }>(
        'SELECT pg_try_advisory_lock(hashtext($1)) AS locked',
        [lockName],
      );
      locked = lock.rows[0]?.locked === true;
      if (!locked) return { acquired: false };
      return { acquired: true, result: await work() };
    } finally {
      if (locked) {
        await lockClient
          .query('SELECT pg_advisory_unlock(hashtext($1))', [lockName])
          .catch(onUnlockError);
      }
      lockClient.release();
    }
  }

  /**
   * Next batch of media rows past their retention window (consent override,
   * else default days), keyset-paginated on (created_at, id). created_at is
   * read back as text: a JS Date drops microseconds, which would make the
   * keyset cursor re-select the same row forever.
   */
  async findExpiredMediaBatch(
    defaultDays: number,
    batchSize: number,
    cursor: ExpiredMediaCursor | null,
  ): Promise<ExpiredMediaRow[]> {
    const result = await this.query<ExpiredMediaRow>(
      `SELECT media.id, media.minio_path, media.created_at::text AS created_at
       ${EXPIRED_MEDIA_FROM}
         AND ($3::timestamptz IS NULL
              OR (media.created_at, media.id) > ($3::timestamptz, $4::uuid))
       ORDER BY media.created_at ASC, media.id ASC
       LIMIT $2`,
      [defaultDays, batchSize, cursor?.createdAt ?? null, cursor?.id ?? null],
    );
    return result.rows;
  }

  /** Delete one media row; true when a row was actually removed. */
  async deleteMediaRecord(id: string, minioPath: string): Promise<boolean> {
    const result = await this.query(
      'DELETE FROM interview_media WHERE id = $1 AND minio_path = $2',
      [id, minioPath],
    );
    return (result.rowCount ?? 0) > 0;
  }

  /**
   * Expired media rows still waiting for the purge, counted up to `cap + 1`
   * (same predicate as `findExpiredMediaBatch`) so a huge backlog stays cheap.
   */
  async countExpiredCapped(defaultDays: number, cap: number): Promise<number> {
    const row = await this.queryOne<{ n: number }>(
      `SELECT COUNT(*)::int AS n FROM (
         SELECT 1 ${EXPIRED_MEDIA_FROM}
         LIMIT $2
       ) AS expired`,
      [defaultDays, cap + 1],
    );
    return row?.n ?? 0;
  }

  /** Mark a maintenance job as started (one row per job, upserted). */
  async recordRunStart(jobName: string, host: string): Promise<void> {
    await this.query(
      `INSERT INTO maintenance_job_runs
         (job_name, status, host, started_at, finished_at, summary, error)
       VALUES ($1, 'running', $2, NOW(), NULL, '{}'::jsonb, NULL)
       ON CONFLICT (job_name) DO UPDATE
         SET status = 'running', host = EXCLUDED.host, started_at = NOW(),
             finished_at = NULL, summary = '{}'::jsonb, error = NULL`,
      [jobName, host],
    );
  }

  /** Record how the current run of a job ended. */
  async recordRunFinish(
    jobName: string,
    finish: MaintenanceRunFinish,
  ): Promise<void> {
    await this.query(
      `UPDATE maintenance_job_runs
          SET status = $2, finished_at = NOW(), summary = $3::jsonb, error = $4
        WHERE job_name = $1`,
      [
        jobName,
        finish.status,
        JSON.stringify(finish.summary ?? {}),
        finish.error ?? null,
      ],
    );
  }

  /** Latest run of a job, or null when it never ran. */
  findLastRun(jobName: string): Promise<MaintenanceJobRunRow | null> {
    return this.queryOne<MaintenanceJobRunRow>(
      `SELECT job_name, status, host, started_at, finished_at, summary, error
         FROM maintenance_job_runs WHERE job_name = $1`,
      [jobName],
    );
  }
}
