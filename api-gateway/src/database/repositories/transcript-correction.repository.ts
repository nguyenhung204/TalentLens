import { Injectable } from '@nestjs/common';
import { PoolClient } from 'pg';
import { BaseRepository } from '../base.repository';

export interface TranscriptCorrectionRow {
  id: string;
  question_index: number;
  previous_text: string | null;
  corrected_text: string;
  reason: string;
  corrected_by: string | null;
  corrected_at: Date;
}

export interface InsertTranscriptCorrectionInput {
  sessionId: string;
  questionIndex: number;
  previousText: string | null;
  correctedText: string;
  reason: string;
  correctedBy: string;
}

/**
 * Persistence boundary for HR transcript corrections (transcript_corrections
 * plus the live answer text they replace).
 */
@Injectable()
export class TranscriptCorrectionRepository extends BaseRepository {
  /** Row-lock the answer being corrected; null when the question is missing. */
  async lockAnswer(
    client: PoolClient,
    sessionId: string,
    questionIndex: number,
  ): Promise<{ answer_text: string | null } | null> {
    const current = await this.queryWith<{ answer_text: string | null }>(
      client,
      `SELECT answer_text FROM interview_qa
         WHERE session_id = $1 AND question_index = $2
         FOR UPDATE`,
      [sessionId, questionIndex],
    );
    if (current.rowCount === 0) return null;
    return current.rows[0];
  }

  /** Returns the new row with `corrected_by` NULL (caller fills the email). */
  async insert(
    client: PoolClient,
    input: InsertTranscriptCorrectionInput,
  ): Promise<TranscriptCorrectionRow> {
    const inserted = await this.queryWith<TranscriptCorrectionRow>(
      client,
      `INSERT INTO transcript_corrections
           (session_id, question_index, previous_text, corrected_text, reason, corrected_by)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING id, question_index, previous_text, corrected_text, reason,
                   corrected_at, NULL::text AS corrected_by`,
      [
        input.sessionId,
        input.questionIndex,
        input.previousText,
        input.correctedText,
        input.reason,
        input.correctedBy,
      ],
    );
    return inserted.rows[0];
  }

  async updateAnswerText(
    client: PoolClient,
    sessionId: string,
    questionIndex: number,
    text: string,
    correctedBy: string,
  ): Promise<void> {
    await this.queryWith(
      client,
      `UPDATE interview_qa
         SET answer_text = $3,
             answer_text_corrected_at = NOW(),
             answer_text_corrected_by = $4
         WHERE session_id = $1 AND question_index = $2`,
      [sessionId, questionIndex, text, correctedBy],
    );
  }

  async markSessionCorrected(
    client: PoolClient,
    sessionId: string,
  ): Promise<void> {
    await this.queryWith(
      client,
      `UPDATE interview_sessions SET transcript_corrected_at = NOW()
         WHERE id = $1`,
      [sessionId],
    );
  }

  async listForSession(sessionId: string): Promise<TranscriptCorrectionRow[]> {
    const result = await this.query<TranscriptCorrectionRow>(
      `SELECT tc.id, tc.question_index, tc.previous_text, tc.corrected_text,
                tc.reason, tc.corrected_at, u.email AS corrected_by
         FROM transcript_corrections tc
         LEFT JOIN users u ON u.id = tc.corrected_by
         WHERE tc.session_id = $1
         ORDER BY tc.question_index, tc.corrected_at, tc.id`,
      [sessionId],
    );
    return result.rows;
  }

  async findSessionCorrectedAt(sessionId: string): Promise<Date | null> {
    const row = await this.queryOne<{ transcript_corrected_at: Date | null }>(
      `SELECT transcript_corrected_at FROM interview_sessions WHERE id = $1`,
      [sessionId],
    );
    return row?.transcript_corrected_at ?? null;
  }
}
