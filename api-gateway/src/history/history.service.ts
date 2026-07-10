import { Injectable, Inject, NotFoundException } from '@nestjs/common';
import { Pool } from 'pg';
import { PG_POOL } from './pg.provider';
import type {
  InterviewSessionSummary,
  InterviewSessionDetail,
  InterviewQAEntry,
  PaginatedResponse,
} from './interfaces';

@Injectable()
export class HistoryService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool) {}

  async getHistory(
    userId: string,
    page: number,
    pageSize: number,
  ): Promise<PaginatedResponse<InterviewSessionSummary>> {
    const offset = (page - 1) * pageSize;

    const countResult = await this.pool.query(
      'SELECT COUNT(*) AS total FROM interview_sessions WHERE user_id = $1',
      [userId],
    );
    const total = parseInt(countResult.rows[0].total, 10);

    const itemsResult = await this.pool.query(
      `SELECT id, job_description_id, cv_document_id, status,
              started_at, completed_at, duration_seconds, overall_score, created_at
       FROM interview_sessions
       WHERE user_id = $1
       ORDER BY created_at DESC
       LIMIT $2 OFFSET $3`,
      [userId, pageSize, offset],
    );

    const items: InterviewSessionSummary[] = itemsResult.rows;
    const totalPages = Math.ceil(total / pageSize);

    return {
      items,
      total,
      page,
      pageSize,
      totalPages,
    };
  }

  async getSessionDetail(
    userId: string,
    sessionId: string,
  ): Promise<InterviewSessionDetail> {
    const sessionResult = await this.pool.query(
      `SELECT id, user_id, job_description_id, cv_document_id, status,
              started_at, completed_at, duration_seconds, overall_score, summary, created_at
       FROM interview_sessions
       WHERE id = $1 AND user_id = $2`,
      [sessionId, userId],
    );

    if (sessionResult.rows.length === 0) {
      throw new NotFoundException('Interview session not found');
    }

    const session = sessionResult.rows[0];

    const qaResult = await this.pool.query(
      `SELECT id, question_index, question_text, answer_text,
              answer_audio_path, score, feedback, created_at
       FROM interview_qa
       WHERE session_id = $1
       ORDER BY question_index ASC`,
      [sessionId],
    );

    const questions: InterviewQAEntry[] = qaResult.rows;

    return {
      ...session,
      questions,
    };
  }
}
