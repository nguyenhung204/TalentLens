import { Injectable } from '@nestjs/common';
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
}
