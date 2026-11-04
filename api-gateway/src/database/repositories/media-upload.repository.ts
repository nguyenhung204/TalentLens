import { Injectable } from '@nestjs/common';
import { PoolClient } from 'pg';
import { BaseRepository } from '../base.repository';

/** media_upload_reservations row (candidate-side chunk upload ledger). */
export interface MediaReservationRow {
  id: string;
  session_id: string;
  media_type: string;
  question_index: number;
  chunk_index: number;
  minio_path: string;
  status: string;
  content_type: string | null;
  byte_size: number | null;
  [column: string]: unknown;
}

/** Persistence boundary for upload reservations, manifests and rich-media jobs. */
@Injectable()
export class MediaUploadRepository extends BaseRepository {
  /** Reservations of a session that still count toward the snapshot cap. */
  async countActiveSnapshotReservations(sessionId: string): Promise<number> {
    const row = await this.queryOne<{ n: number }>(
      `SELECT COUNT(*)::int AS n FROM media_upload_reservations
         WHERE session_id = $1 AND media_type = 'proctor_snapshot'
           AND status <> 'failed'`,
      [sessionId],
    );
    return row?.n ?? 0;
  }

  async insertPendingReservation(input: {
    id: string;
    sessionId: string;
    mediaType: string;
    questionIndex: number;
    chunkIndex: number;
    minioPath: string;
    contentType: string;
  }): Promise<void> {
    await this.query(
      `INSERT INTO media_upload_reservations
       (id, session_id, media_type, question_index, chunk_index, minio_path, status, content_type)
       VALUES ($1,$2,$3,$4,$5,$6,'pending',$7)`,
      [
        input.id,
        input.sessionId,
        input.mediaType,
        input.questionIndex,
        input.chunkIndex,
        input.minioPath,
        input.contentType,
      ],
    );
  }

  async findReservation(
    reservationId: string,
    sessionId: string,
  ): Promise<MediaReservationRow | null> {
    return this.queryOne<MediaReservationRow>(
      `SELECT * FROM media_upload_reservations
       WHERE id = $1 AND session_id = $2`,
      [reservationId, sessionId],
    );
  }

  async markReservationFailed(reservationId: string): Promise<void> {
    await this.query(
      `UPDATE media_upload_reservations SET status = 'failed' WHERE id = $1`,
      [reservationId],
    );
  }

  async markReservationVerified(
    reservationId: string,
    byteSize: number,
  ): Promise<void> {
    await this.query(
      `UPDATE media_upload_reservations
       SET status = 'verified', byte_size = $1, verified_at = NOW()
       WHERE id = $2`,
      [byteSize, reservationId],
    );
  }

  /** Verified proctor-snapshot paths among the candidate paths of a session. */
  async findVerifiedSnapshotPaths(
    sessionId: string,
    minioPaths: string[],
  ): Promise<string[]> {
    const result = await this.query<{ minio_path: string }>(
      `SELECT minio_path FROM media_upload_reservations
         WHERE session_id = $1
           AND media_type = 'proctor_snapshot'
           AND status = 'verified'
           AND minio_path = ANY($2::text[])`,
      [sessionId, minioPaths],
    );
    return result.rows.map((row) => row.minio_path);
  }

  /** Non-snapshot reservations in manifest order (inside the finalize tx). */
  async listManifestReservations(
    client: PoolClient,
    sessionId: string,
  ): Promise<MediaReservationRow[]> {
    const result = await this.queryWith<MediaReservationRow>(
      client,
      `SELECT * FROM media_upload_reservations
         WHERE session_id = $1
           AND media_type <> 'proctor_snapshot'
         ORDER BY media_type, question_index, chunk_index, created_at`,
      [sessionId],
    );
    return result.rows;
  }

  /**
   * Latest complete manifest of a session (inside the finalize tx, after the
   * session row lock) — the identity a re-finalization is compared against.
   */
  async findLatestCompleteManifest(
    client: PoolClient,
    sessionId: string,
  ): Promise<{ revision: number; manifest: unknown } | null> {
    return this.queryOneWith<{ revision: number; manifest: unknown }>(
      client,
      `SELECT revision, manifest FROM session_media_manifests
         WHERE session_id = $1 AND is_complete
         ORDER BY revision DESC
         LIMIT 1`,
      [sessionId],
    );
  }

  async insertCompleteManifest(
    client: PoolClient,
    sessionId: string,
    revision: number,
    manifestJson: string,
  ): Promise<void> {
    await this.queryWith(
      client,
      `INSERT INTO session_media_manifests (session_id, revision, manifest, is_complete, finalized_at)
         VALUES ($1, $2, $3, TRUE, NOW())`,
      [sessionId, revision, manifestJson],
    );
  }

  /** (Re)queue the rich-media job for the new manifest revision. */
  async requeueRichMediaJob(
    client: PoolClient,
    sessionId: string,
    revision: number,
  ): Promise<void> {
    await this.queryWith(
      client,
      `INSERT INTO rich_media_jobs
           (session_id, manifest_revision, status, attempt_count, next_attempt_at,
            lease_token, lease_expires_at, last_error, updated_at)
         VALUES ($1, $2, 'pending', 0, NOW(), NULL, NULL, NULL, NOW())
         ON CONFLICT (session_id) DO UPDATE SET
           manifest_revision = EXCLUDED.manifest_revision,
           status = 'pending',
           attempt_count = 0,
           next_attempt_at = NOW(),
           lease_token = NULL,
           lease_expires_at = NULL,
           last_error = NULL,
           updated_at = NOW()`,
      [sessionId, revision],
    );
  }

  /**
   * Re-finalize of an unchanged recording: put a `failed` job of this revision
   * back to `pending`. Any other state (pending, retry_wait, processing, ready)
   * or another revision is left untouched. Returns whether a row was reset.
   */
  async resetFailedRichMediaJob(
    client: PoolClient,
    sessionId: string,
    revision: number,
  ): Promise<boolean> {
    const result = await this.queryWith<{ session_id: string }>(
      client,
      `UPDATE rich_media_jobs
           SET status = 'pending', attempt_count = 0, next_attempt_at = NOW(),
               lease_token = NULL, lease_expires_at = NULL, last_error = NULL,
               updated_at = NOW()
         WHERE session_id = $1 AND manifest_revision = $2 AND status = 'failed'
         RETURNING session_id`,
      [sessionId, revision],
    );
    return (result.rowCount ?? 0) > 0;
  }
}
