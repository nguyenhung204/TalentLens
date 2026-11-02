import { Injectable } from '@nestjs/common';
import { PoolClient } from 'pg';
import { BaseRepository } from '../base.repository';

/** Same sanitisation as ai-service ``tts_clips._safe_key_part``. */
export function safeTtsKeyPart(questionId: string): string {
  return (questionId || 'unknown')
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .slice(0, 80);
}

/**
 * POSIX regex matching exactly ``…/tts/{qid}-{seq}.wav`` for one question id.
 * ``seq`` never contains '-', so ``hr-q-2`` does not match
 * ``hr-q-2-encourage-1-<seq>.wav`` (a LIKE prefix did, and '_' was a wildcard).
 */
export function ttsClipKeyPattern(questionId: string): string {
  const escaped = safeTtsKeyPart(questionId).replace(/\./g, '\\.');
  return `/tts/${escaped}-[^/-]+\\.wav$`;
}

/** Persistence operations for interview_media that are shared by realtime flows. */
@Injectable()
export class InterviewMediaRepository extends BaseRepository {
  /**
   * Move ONE persisted TTS clip to the audible playhead. ``provisionalStartMs``
   * (the tts_start_ms the gateway sent with the request, which the clip row
   * was inserted with) picks the exact playback, so a repeat-question replay
   * never drags the earlier clip of the same question along.
   */
  async updateTtsPlayhead(
    sessionId: string,
    questionId: string,
    startMs: number,
    provisionalStartMs?: number | null,
  ): Promise<number> {
    const start = Math.max(0, Math.floor(startMs));
    const provisional =
      provisionalStartMs != null && Number.isFinite(provisionalStartMs)
        ? Math.max(0, Math.floor(provisionalStartMs))
        : null;
    const result = await this.query(
      `UPDATE interview_media
       SET start_ms = $1,
           end_ms = $1 + GREATEST(0, COALESCE(end_ms, 0) - COALESCE(start_ms, 0))
       WHERE id = (
         SELECT id FROM interview_media
         WHERE session_id = $2
           AND media_type = 'tts'
           AND minio_path ~ $3
           AND ($4::int IS NULL OR start_ms = $4::int)
         ORDER BY start_ms DESC, created_at DESC
         LIMIT 1
       )`,
      [start, sessionId, ttsClipKeyPattern(questionId), provisional],
    );
    return result.rowCount ?? 0;
  }

  /** Register a client-reported media segment; returns the stored row. */
  async insertSegment(input: {
    sessionId: string;
    questionIndex: number;
    mediaType: string;
    minioPath: string;
    startMs: number;
    endMs: number;
  }): Promise<Record<string, unknown>> {
    const result = await this.query(
      `INSERT INTO interview_media
       (session_id, question_index, media_type, minio_path, start_ms, end_ms)
       VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
      [
        input.sessionId,
        input.questionIndex,
        input.mediaType,
        input.minioPath,
        input.startMs,
        input.endMs,
      ],
    );
    return result.rows[0];
  }

  async listBySession(sessionId: string): Promise<Record<string, unknown>[]> {
    const result = await this.query(
      `SELECT * FROM interview_media WHERE session_id = $1 ORDER BY question_index, start_ms`,
      [sessionId],
    );
    return result.rows;
  }

  /**
   * Ordering placeholders for a verified chunk: rich-media-worker rewrites
   * start_ms/end_ms later. Idempotent on (session_id, minio_path).
   */
  async upsertChunkPlaceholder(
    client: PoolClient,
    input: {
      sessionId: string;
      questionIndex: number;
      mediaType: string;
      minioPath: string;
      startMs: number;
      endMs: number;
    },
  ): Promise<void> {
    await this.queryWith(
      client,
      `INSERT INTO interview_media
           (session_id, question_index, media_type, minio_path, start_ms, end_ms)
           VALUES ($1,$2,$3,$4,$5,$6)
           ON CONFLICT (session_id, minio_path) DO UPDATE SET
             question_index = EXCLUDED.question_index,
             media_type = EXCLUDED.media_type,
             start_ms = EXCLUDED.start_ms,
             end_ms = EXCLUDED.end_ms`,
      [
        input.sessionId,
        input.questionIndex,
        input.mediaType,
        input.minioPath,
        input.startMs,
        input.endMs,
      ],
    );
  }

  /** Session id + owner, for the media write-access check. */
  async findOwnerForMedia(
    sessionId: string,
  ): Promise<{ id: string; user_id: string } | null> {
    return this.queryOne<{ id: string; user_id: string }>(
      `SELECT s.id, s.user_id FROM interview_sessions s WHERE s.id = $1`,
      [sessionId],
    );
  }

  /** Session fields needed by the media read-access check. */
  async findForMediaReadAccess(sessionId: string): Promise<{
    id: string;
    user_id: string;
    campaign_id: string | null;
    status: string;
  } | null> {
    return this.queryOne(
      `SELECT s.id, s.user_id, s.campaign_id, s.status
       FROM interview_sessions s WHERE s.id = $1`,
      [sessionId],
    );
  }

  /**
   * Lock the session row and return its manifest revision (null when the
   * session does not exist). Serializes manifest finalization.
   */
  async lockMediaManifestRevision(
    client: PoolClient,
    sessionId: string,
  ): Promise<{ media_manifest_revision: number | null } | null> {
    return this.queryOneWith<{ media_manifest_revision: number | null }>(
      client,
      `SELECT media_manifest_revision FROM interview_sessions
         WHERE id = $1 FOR UPDATE`,
      [sessionId],
    );
  }

  /** Record the new manifest revision and advance to awaiting_media. */
  async applyMediaManifestRevision(
    client: PoolClient,
    sessionId: string,
    revision: number,
  ): Promise<void> {
    await this.queryWith(
      client,
      `UPDATE interview_sessions
         SET media_manifest_revision = $1,
             status = CASE
               WHEN status IN (
                 'system_failed', 'forfeited', 'completed',
                 'evaluating', 'evaluation_failed', 'media_failed'
               ) THEN status
               ELSE 'awaiting_media'
             END
         WHERE id = $2`,
      [revision, sessionId],
    );
  }

  /** First recording epoch wins: only set when still null. */
  async setRecordingStartedAtIfUnset(
    client: PoolClient,
    sessionId: string,
    recordingStartedAt: string,
  ): Promise<void> {
    await this.queryWith(
      client,
      `UPDATE interview_sessions
           SET recording_started_at = COALESCE(recording_started_at, $2::timestamptz)
           WHERE id = $1`,
      [sessionId, recordingStartedAt],
    );
  }

  /** Merge capture flags (distinct, sorted); returns the resulting flags. */
  async mergeCaptureFlags(
    client: PoolClient,
    sessionId: string,
    flags: string[],
  ): Promise<string[]> {
    const row = await this.queryOneWith<{ capture_flags: string[] | null }>(
      client,
      `UPDATE interview_sessions
         SET capture_flags = ARRAY(
           SELECT DISTINCT f FROM unnest(capture_flags || $2::text[]) AS f ORDER BY f
         )
         WHERE id = $1
         RETURNING capture_flags`,
      [sessionId, flags],
    );
    return row?.capture_flags ?? [];
  }

  /** Capture flags + recording epoch; null row when unavailable (not migrated). */
  async findCaptureState(sessionId: string): Promise<{
    capture_flags?: string[] | null;
    recording_started_at?: Date | null;
  } | null> {
    return this.queryOne<{
      capture_flags?: string[] | null;
      recording_started_at?: Date | null;
    }>(
      `SELECT capture_flags, recording_started_at
         FROM interview_sessions WHERE id = $1`,
      [sessionId],
    ).catch(() => null);
  }
}
