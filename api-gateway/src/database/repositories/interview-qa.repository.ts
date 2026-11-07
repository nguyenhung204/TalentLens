import { Injectable } from '@nestjs/common';
import { PoolClient } from 'pg';
import { BaseRepository } from '../base.repository';

export interface QARow {
  id: string;
  session_id: string;
  question_index: number;
  question_text: string;
  answer_text: string | null;
  answer_audio_path: string | null;
  score: number | null;
  feedback: Record<string, unknown> | null;
  created_at: Date;
  answer_summary?: string | null;
  semantic_match?: string | null;
  expected_answer_fit?: string | null;
  video_segment_id?: string | null;
  question_source?: string | null;
  expected_concepts?: unknown;
}

export interface UpsertAnswerInput {
  sessionId: string;
  questionIndex: number;
  questionText: string;
  answerText: string;
  answerAudioPath?: string | null;
  /** Recording-clock ms when the mic opened for this answer (migration 48). */
  answerStartMs?: number | null;
}

export interface OfflineTranscriptProgress {
  withAudio: number;
  decided: number;
}

/**
 * InterviewQARepository — single source of truth for interview_qa table.
 */
@Injectable()
export class InterviewQARepository extends BaseRepository {
  /**
   * Upsert answer with append semantics (soft-turn follow-ups on same question_index).
   */
  async upsertAnswer(
    input: UpsertAnswerInput,
    client?: PoolClient,
  ): Promise<QARow> {
    const sql = `INSERT INTO interview_qa (session_id, question_index, question_text, answer_text, answer_audio_path, answer_start_ms)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (session_id, question_index)
       DO UPDATE SET
         answer_text = CASE
           WHEN NULLIF(BTRIM(interview_qa.answer_text), '') IS NULL
             THEN EXCLUDED.answer_text
           WHEN NULLIF(BTRIM(EXCLUDED.answer_text), '') IS NULL
             THEN interview_qa.answer_text
           WHEN interview_qa.answer_text = EXCLUDED.answer_text
             OR RIGHT(interview_qa.answer_text, LENGTH(EXCLUDED.answer_text) + 1)
                = E'\\n' || EXCLUDED.answer_text
             THEN interview_qa.answer_text
           ELSE interview_qa.answer_text || E'\\n' || EXCLUDED.answer_text
         END,
         question_text = EXCLUDED.question_text,
         answer_audio_path = COALESCE(EXCLUDED.answer_audio_path, interview_qa.answer_audio_path),
         -- Follows the newest turn like answer_audio_path: the stored WAV is
         -- the latest turn's recording, so its start must be too.
         answer_start_ms = COALESCE(EXCLUDED.answer_start_ms, interview_qa.answer_start_ms)
       RETURNING *`;
    const values = [
      input.sessionId,
      input.questionIndex,
      input.questionText,
      input.answerText,
      input.answerAudioPath ?? null,
      input.answerStartMs ?? null,
    ];
    const result = client
      ? await this.queryWith<QARow>(client, sql, values)
      : await this.query<QARow>(sql, values);
    return result.rows[0];
  }

  /** All answered QAs for a session, ordered by index. */
  async findAnsweredBySession(sessionId: string): Promise<QARow[]> {
    const result = await this.query<QARow>(
      `SELECT * FROM interview_qa
       WHERE session_id = $1 AND answer_text IS NOT NULL
       ORDER BY question_index ASC`,
      [sessionId],
    );
    return result.rows;
  }

  /** All QAs for a session (including unanswered). */
  async findBySession(sessionId: string): Promise<QARow[]> {
    const result = await this.query<QARow>(
      `SELECT id, question_index, question_text, answer_text,
              answer_audio_path, score, feedback, created_at,
              answer_summary, semantic_match, expected_answer_fit,
              video_segment_id, question_source, expected_concepts
       FROM interview_qa
       WHERE session_id = $1
       ORDER BY question_index ASC`,
      [sessionId],
    );
    return result.rows;
  }

  /** Update answer audio path (used by audio-assembled consumer). */
  async updateAudioPath(
    sessionId: string,
    questionId: string,
    audioPath: string,
    client?: PoolClient,
  ): Promise<void> {
    const sql = `UPDATE interview_qa SET answer_audio_path = $3 WHERE session_id = $1 AND id = $2`;
    if (client) {
      await this.queryWith(client, sql, [sessionId, questionId, audioPath]);
    } else {
      await this.query(sql, [sessionId, questionId, audioPath]);
    }
  }

  async attachAudioByQaId(
    sessionId: string,
    qaId: string,
    audioPath: string,
  ): Promise<string | null> {
    return this.attachAudio(`WHERE session_id = $2 AND id = $3`, [
      audioPath,
      sessionId,
      qaId,
    ]);
  }

  async attachAudioByQuestionIndex(
    sessionId: string,
    questionIndex: number,
    audioPath: string,
  ): Promise<string | null> {
    return this.attachAudio(`WHERE session_id = $2 AND question_index = $3`, [
      audioPath,
      sessionId,
      questionIndex,
    ]);
  }

  async attachAudioToFirstUnassigned(
    sessionId: string,
    audioPath: string,
  ): Promise<string | null> {
    // Idempotent under redelivery: if this exact recording is already
    // attached to a row of the session, return that row instead of claiming
    // the next unassigned question (Q1's audio must never land on Q2).
    // SKIP LOCKED keeps two concurrent attaches from picking the same row.
    const result = await this.query<{ id: string }>(
      `WITH existing AS (
         SELECT id FROM interview_qa
         WHERE session_id = $2 AND answer_audio_path = $1
         LIMIT 1
       ), claimed AS (
         UPDATE interview_qa SET answer_audio_path = $1
         WHERE NOT EXISTS (SELECT 1 FROM existing)
           AND id = (
             SELECT id FROM interview_qa
             WHERE session_id = $2 AND answer_audio_path IS NULL
             ORDER BY question_index ASC
             LIMIT 1
             FOR UPDATE SKIP LOCKED
           )
         RETURNING id
       )
       SELECT id FROM existing
       UNION ALL
       SELECT id FROM claimed
       LIMIT 1`,
      [audioPath, sessionId],
    );
    return result.rows[0]?.id ?? null;
  }

  async addCadenceSignal(
    qaId: string,
    cadence: Record<string, unknown>,
  ): Promise<void> {
    await this.query(
      `UPDATE interview_qa
       SET feedback = COALESCE(feedback, '{}'::jsonb)
         || jsonb_build_object(
              'proctor_signals',
              COALESCE(feedback->'proctor_signals', '{}'::jsonb)
                || jsonb_build_object('cadence', $1::jsonb)
            )
       WHERE id = $2`,
      [JSON.stringify(cadence), qaId],
    );
  }

  /** STT confidence summary for HR review (contract P5: feedback.stt). */
  async addSttFeedback(
    qaId: string,
    stt: Record<string, unknown> | object,
  ): Promise<void> {
    await this.query(
      `UPDATE interview_qa
       SET feedback = COALESCE(feedback, '{}'::jsonb)
         || jsonb_build_object('stt', $1::jsonb)
       WHERE id = $2`,
      [JSON.stringify(stt), qaId],
    );
  }

  async markOfflineTranscriptFailed(qaId: string): Promise<void> {
    await this.query(
      `UPDATE interview_qa
       SET feedback = COALESCE(feedback, '{}'::jsonb)
         || jsonb_build_object('transcript_source', 'offline_failed')
       WHERE id = $1
         AND COALESCE(feedback->>'transcript_source', '') = ''`,
      [qaId],
    );
  }

  async recordOfflineTranscriptKept(
    qaId: string,
    offline: string,
  ): Promise<void> {
    await this.query(
      `UPDATE interview_qa
       SET feedback = COALESCE(feedback, '{}'::jsonb)
         || jsonb_build_object(
              'transcript_source', 'live_kept',
              'answer_text_offline', $1::text
            )
       WHERE id = $2`,
      [offline, qaId],
    );
  }

  async replaceWithOfflineTranscript(
    qaId: string,
    offline: string,
    live: string,
  ): Promise<void> {
    await this.query(
      `UPDATE interview_qa
       SET answer_text = $1,
           feedback = COALESCE(feedback, '{}'::jsonb)
             || jsonb_build_object(
                  'transcript_source', 'offline',
                  'answer_text_live', $2::text
                )
       WHERE id = $3
         -- Redelivery must not overwrite the preserved live transcript with
         -- the offline text that already replaced it.
         AND COALESCE(feedback->>'transcript_source', '') <> 'offline'
         -- A late offline STT write-back must never overwrite an HR
         -- transcript correction (migration 44).
         AND answer_text_corrected_at IS NULL`,
      [offline, live, qaId],
    );
  }

  async getOfflineTranscriptProgress(
    sessionId: string,
  ): Promise<OfflineTranscriptProgress> {
    const result = await this.query<{
      with_audio: number;
      decided: number;
    }>(
      `SELECT
         COUNT(*) FILTER (
           WHERE NULLIF(BTRIM(answer_audio_path), '') IS NOT NULL
         )::int AS with_audio,
         COUNT(*) FILTER (
           WHERE NULLIF(BTRIM(answer_audio_path), '') IS NOT NULL
             AND COALESCE(feedback->>'transcript_source', '') <> ''
         )::int AS decided
       FROM interview_qa WHERE session_id = $1`,
      [sessionId],
    );
    return {
      withAudio: Number(result.rows[0]?.with_audio ?? 0),
      decided: Number(result.rows[0]?.decided ?? 0),
    };
  }

  private async attachAudio(
    whereSql: string,
    values: unknown[],
  ): Promise<string | null> {
    const result = await this.query<{ id: string }>(
      `UPDATE interview_qa SET answer_audio_path = $1 ${whereSql} RETURNING id`,
      values,
    );
    return result.rows[0]?.id ?? null;
  }

  /** Update evaluation score/feedback for a QA. */
  async updateEvaluation(
    qaId: string,
    score: number,
    feedback: unknown,
    client?: PoolClient,
  ): Promise<void> {
    const sql = `UPDATE interview_qa SET score = $2, feedback = COALESCE(feedback, '{}'::jsonb) || $3::jsonb WHERE id = $1`;
    const values = [qaId, score, JSON.stringify(feedback)];
    if (client) {
      await this.queryWith(client, sql, values);
    } else {
      await this.query(sql, values);
    }
  }

  async upsertCompletionEvaluation(
    client: PoolClient,
    input: {
      sessionId: string;
      questionIndex: number;
      questionText?: string;
      answerText?: string;
      score: number;
      feedback: unknown;
      answerSummary: string | null;
      expectedAnswerFit: string | null;
      semanticMatchJson: string | null;
      expectedConceptsJson: string | null;
    },
  ): Promise<void> {
    await this.queryWith(
      client,
      `INSERT INTO interview_qa (
         session_id, question_index, question_text, answer_text, score, feedback,
         answer_summary, expected_answer_fit, semantic_match, expected_concepts
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, COALESCE($10::jsonb, '[]'::jsonb))
       ON CONFLICT (session_id, question_index) DO UPDATE SET
         score = EXCLUDED.score,
         feedback = COALESCE(interview_qa.feedback, '{}'::jsonb) || EXCLUDED.feedback,
         answer_text = COALESCE(NULLIF(EXCLUDED.answer_text, ''), interview_qa.answer_text),
         question_text = COALESCE(NULLIF(EXCLUDED.question_text, ''), interview_qa.question_text),
         answer_summary = COALESCE(EXCLUDED.answer_summary, interview_qa.answer_summary),
         expected_answer_fit = COALESCE(EXCLUDED.expected_answer_fit, interview_qa.expected_answer_fit),
         semantic_match = COALESCE(EXCLUDED.semantic_match, interview_qa.semantic_match),
         expected_concepts = CASE WHEN EXCLUDED.expected_concepts = '[]'::jsonb THEN interview_qa.expected_concepts ELSE EXCLUDED.expected_concepts END`,
      [
        input.sessionId,
        input.questionIndex,
        input.questionText ?? '',
        input.answerText ?? '',
        input.score,
        JSON.stringify(input.feedback ?? {}),
        input.answerSummary,
        input.expectedAnswerFit,
        input.semanticMatchJson,
        input.expectedConceptsJson,
      ],
    );
  }

  /** Find a single QA row by ID. */
  async findById(qaId: string): Promise<QARow | null> {
    return this.queryOne<QARow>('SELECT * FROM interview_qa WHERE id = $1', [
      qaId,
    ]);
  }

  /** Find by session + question index. */
  async findBySessionAndIndex(
    sessionId: string,
    questionIndex: number,
  ): Promise<QARow | null> {
    return this.queryOne<QARow>(
      'SELECT * FROM interview_qa WHERE session_id = $1 AND question_index = $2',
      [sessionId, questionIndex],
    );
  }
}
