import { Injectable } from '@nestjs/common';
import { BaseRepository } from '../base.repository';

/** Persistence operations for interview_media that are shared by realtime flows. */
@Injectable()
export class InterviewMediaRepository extends BaseRepository {
  async updateTtsPlayhead(
    sessionId: string,
    questionId: string,
    startMs: number,
  ): Promise<number> {
    const safeQuestionId = (questionId || 'unknown')
      .replace(/[^a-zA-Z0-9._-]+/g, '_')
      .slice(0, 80);
    const start = Math.max(0, Math.floor(startMs));
    const result = await this.query(
      `UPDATE interview_media
       SET start_ms = $1,
           end_ms = $1 + GREATEST(0, COALESCE(end_ms, 0) - COALESCE(start_ms, 0))
       WHERE session_id = $2
         AND media_type = 'tts'
         AND minio_path LIKE $3`,
      [start, sessionId, `%/tts/${safeQuestionId}-%`],
    );
    return result.rowCount ?? 0;
  }
}
