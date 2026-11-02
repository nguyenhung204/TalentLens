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
       FROM interview_media AS media
       LEFT JOIN LATERAL (
         SELECT MIN(retention_days) AS retention_days
         FROM consents
         WHERE session_id = media.session_id
       ) AS consent ON TRUE
       WHERE media.created_at < NOW() - (
         GREATEST(1, COALESCE(consent.retention_days, $1)) || ' days'
       )::interval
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
}
