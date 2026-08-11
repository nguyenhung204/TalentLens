import { Injectable, NotFoundException, Inject } from '@nestjs/common';
import { Pool } from 'pg';
import { PG_POOL } from './pg.provider';
import { InterviewSession } from './interfaces';

/**
 * Read-only session lookups. Must not depend on InterviewService,
 * RealtimeGateway, or SESSION_REALTIME_NOTIFIER.
 */
@Injectable()
export class SessionQueryService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool) {}

  async getSession(sessionId: string): Promise<InterviewSession> {
    const result = await this.pool.query(
      'SELECT * FROM interview_sessions WHERE id = $1',
      [sessionId],
    );

    if (result.rows.length === 0) {
      throw new NotFoundException(
        `Interview session with id ${sessionId} not found`,
      );
    }

    return result.rows[0] as InterviewSession;
  }

  /**
   * Correct TTS adelay after the client reports when speech was actually audible.
   * Matches persist path pattern sessions/{sid}/tts/{qid}-*.wav
   */
  async updateTtsPlayhead(
    sessionId: string,
    questionId: string,
    startMs: number,
  ): Promise<number> {
    const safeQid = (questionId || 'unknown')
      .replace(/[^a-zA-Z0-9._-]+/g, '_')
      .slice(0, 80);
    const start = Math.max(0, Math.floor(startMs));
    const result = await this.pool.query(
      `UPDATE interview_media
       SET start_ms = $1,
           end_ms = $1 + GREATEST(0, COALESCE(end_ms, 0) - COALESCE(start_ms, 0))
       WHERE session_id = $2
         AND media_type = 'tts'
         AND minio_path LIKE $3`,
      [start, sessionId, `%/tts/${safeQid}-%`],
    );
    return result.rowCount ?? 0;
  }
}
