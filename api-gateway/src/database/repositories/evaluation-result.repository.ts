import { Injectable } from '@nestjs/common';
import { PoolClient } from 'pg';
import { BaseRepository } from '../base.repository';

export interface EvaluationInputQaRow {
  question_index: number;
  question_text: string;
  answer_text: string | null;
  expected_concepts: unknown;
  feedback: unknown;
  corrected: boolean;
}

export interface EvaluationSessionContextRow {
  language_preference: string | null;
  description_text: string | null;
  questions_snapshot: unknown;
}

export interface QuestionScoreUpdate {
  sessionId: string;
  questionIndex: number;
  score: number;
  feedbackJson: string;
  answerSummary: string;
  expectedAnswerFit: string | null;
  semanticMatchJson: string | null;
}

export interface EvaluationResultInsert {
  runId: string;
  sessionId: string;
  questionIndex: number;
  score: number;
  feedbackJson: string;
}

export interface SessionScoreUpdate {
  sessionId: string;
  overallScore: number;
  summaryJson: string;
  coverageJson: string | null;
}

/**
 * Reads the inputs of a (re-)evaluation and writes its scores back to
 * interview_qa / evaluation_results / interview_sessions.
 */
@Injectable()
export class EvaluationResultRepository extends BaseRepository {
  async findQaForEvaluation(
    sessionId: string,
  ): Promise<EvaluationInputQaRow[]> {
    const result = await this.query<EvaluationInputQaRow>(
      `SELECT question_index, question_text, answer_text, expected_concepts,
                feedback, answer_text_corrected_at IS NOT NULL AS corrected
         FROM interview_qa
         WHERE session_id = $1 AND question_index > 0
         ORDER BY question_index`,
      [sessionId],
    );
    return result.rows;
  }

  async findSessionContext(
    sessionId: string,
  ): Promise<EvaluationSessionContextRow | null> {
    return this.queryOne<EvaluationSessionContextRow>(
      `SELECT s.language_preference, jd.description_text, i.questions_snapshot
         FROM interview_sessions s
         LEFT JOIN job_descriptions jd ON jd.id = s.job_description_id
         LEFT JOIN invites i ON i.id = s.invite_id
         WHERE s.id = $1`,
      [sessionId],
    );
  }

  async findCampaignExpectedAnswers(
    sessionId: string,
  ): Promise<Array<string | null>> {
    const result = await this.query<{ expected_answer: string | null }>(
      `SELECT cq.expected_answer
       FROM interview_sessions s
       JOIN campaign_questions cq ON cq.campaign_id = s.campaign_id
       WHERE s.id = $1
       ORDER BY cq.sort_order ASC, cq.created_at ASC`,
      [sessionId],
    );
    return (result.rows ?? []).map((row) => row.expected_answer);
  }

  async updateQuestionScore(
    client: PoolClient,
    input: QuestionScoreUpdate,
  ): Promise<void> {
    await this.queryWith(
      client,
      `UPDATE interview_qa
           SET score = $3,
               feedback = COALESCE(feedback, '{}'::jsonb) || $4::jsonb,
               answer_summary = COALESCE(NULLIF($5, ''), answer_summary),
               expected_answer_fit = COALESCE($6, expected_answer_fit),
               semantic_match = COALESCE($7::jsonb, semantic_match)
           WHERE session_id = $1 AND question_index = $2`,
      [
        input.sessionId,
        input.questionIndex,
        input.score,
        input.feedbackJson,
        input.answerSummary,
        input.expectedAnswerFit,
        input.semanticMatchJson,
      ],
    );
  }

  async upsertEvaluationResult(
    client: PoolClient,
    input: EvaluationResultInsert,
  ): Promise<void> {
    await this.queryWith(
      client,
      `INSERT INTO evaluation_results (run_id, session_id, question_index, score, feedback)
           VALUES ($1, $2, $3, $4, $5::jsonb)
           ON CONFLICT (run_id, question_index) DO UPDATE SET
             score = EXCLUDED.score, feedback = EXCLUDED.feedback`,
      [
        input.runId,
        input.sessionId,
        input.questionIndex,
        input.score,
        input.feedbackJson,
      ],
    );
  }

  async updateSessionScore(
    client: PoolClient,
    input: SessionScoreUpdate,
  ): Promise<void> {
    await this.queryWith(
      client,
      `UPDATE interview_sessions
         SET overall_score = $2,
             summary = COALESCE(summary, '{}'::jsonb) || $3::jsonb,
             coverage_json = COALESCE($4::jsonb, coverage_json),
             status = CASE WHEN status = 'evaluation_failed' THEN 'completed' ELSE status END,
             completed_at = COALESCE(completed_at, NOW())
         WHERE id = $1`,
      [
        input.sessionId,
        input.overallScore,
        input.summaryJson,
        input.coverageJson,
      ],
    );
  }
}
