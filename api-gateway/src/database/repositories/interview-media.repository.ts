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
}
