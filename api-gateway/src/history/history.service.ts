import { Injectable, Inject, NotFoundException, ForbiddenException } from '@nestjs/common';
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
    // Owner OR HR member of the campaign's organization
    const sessionResult = await this.pool.query(
      `SELECT s.id, s.user_id, s.job_description_id, s.cv_document_id, s.status,
              s.started_at, s.completed_at, s.duration_seconds, s.overall_score,
              s.summary, s.created_at, s.campaign_id, s.candidate_id
       FROM interview_sessions s
       WHERE s.id = $1
         AND (
           s.user_id = $2
           OR EXISTS (
             SELECT 1 FROM campaigns c
             JOIN organization_members om ON om.org_id = c.organization_id
             WHERE c.id = s.campaign_id AND om.user_id = $2
           )
         )`,
      [sessionId, userId],
    );

    if (sessionResult.rows.length === 0) {
      // Distinguish not found vs forbidden lightly
      const exists = await this.pool.query(
        'SELECT 1 FROM interview_sessions WHERE id = $1',
        [sessionId],
      );
      if (exists.rows[0]) {
        throw new ForbiddenException('No access to this interview session');
      }
      throw new NotFoundException('Interview session not found');
    }

    const session = sessionResult.rows[0];

    const qaResult = await this.pool.query(
      `SELECT id, question_index, question_text, answer_text,
              answer_audio_path, score, feedback, created_at,
              answer_summary, semantic_match, expected_answer_fit,
              video_segment_id, question_source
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
