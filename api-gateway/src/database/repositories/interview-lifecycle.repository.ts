import { Injectable } from '@nestjs/common';
import { PoolClient } from 'pg';
import { BaseRepository } from '../base.repository';
import { SessionRow } from './session.repository';

export interface InterruptEventRow {
  id: string;
  attempt_number: number;
  question_index: number;
  reasons: string[];
  created_at: Date;
}

export interface RecordInterruptInput {
  sessionId: string;
  attemptNumber: number;
  questionIndex: number;
  reasons: string[];
  clientMetadata?: Record<string, unknown>;
}

/**
 * Persistence boundary for the interview lifecycle audit trail and transitions
 * which must be performed while the session row is locked.
 */
@Injectable()
export class InterviewLifecycleRepository extends BaseRepository {
  async lockSessionForUser(
    client: PoolClient,
    sessionId: string,
    userId: string,
  ): Promise<SessionRow | null> {
    return this.queryOneWith<SessionRow>(
      client,
      `SELECT * FROM interview_sessions
       WHERE id = $1 AND user_id = $2
       FOR UPDATE`,
      [sessionId, userId],
    );
  }

  async recordInterrupt(
    client: PoolClient,
    input: RecordInterruptInput,
  ): Promise<void> {
    await this.queryWith(
      client,
      `INSERT INTO session_interrupt_events
       (session_id, attempt_number, question_index, reasons, client_metadata)
       VALUES ($1, $2, $3, $4, $5)`,
      [
        input.sessionId,
        input.attemptNumber,
        input.questionIndex,
        input.reasons,
        JSON.stringify(input.clientMetadata ?? {}),
      ],
    );
  }

  async pauseForInterrupt(
    client: PoolClient,
    input: {
      sessionId: string;
      status: 'paused' | 'forfeited';
      attemptCount: number;
      questionIndex: number;
      reasonText: string;
    },
  ): Promise<SessionRow> {
    const result = await this.queryWith<SessionRow>(
      client,
      `UPDATE interview_sessions
       SET status = $1,
           attempt_count = $2,
           current_question_index = $3,
           paused_at = NOW(),
           last_interrupt_reason = $4
       WHERE id = $5
       RETURNING *`,
      [
        input.status,
        input.attemptCount,
        input.questionIndex,
        input.reasonText,
        input.sessionId,
      ],
    );
    return result.rows[0];
  }

  async recordTechnicalReasons(
    client: PoolClient,
    input: {
      sessionId: string;
      questionIndex: number;
      reasons: string[];
      attemptCount: number;
    },
  ): Promise<void> {
    for (const reason of input.reasons) {
      await this.queryWith(
        client,
        `INSERT INTO technical_media_events
         (session_id, question_index, event_type, value_json)
         VALUES ($1, $2, $3, $4)`,
        [
          input.sessionId,
          input.questionIndex,
          reason,
          JSON.stringify({ attempt: input.attemptCount }),
        ],
      );
    }
  }

  async resumeIfPaused(
    client: PoolClient,
    sessionId: string,
  ): Promise<SessionRow> {
    const result = await this.queryWith<SessionRow>(
      client,
      `UPDATE interview_sessions
       SET status = 'interviewing', paused_at = NULL, last_input_at = NOW()
       WHERE id = $1 AND status = 'paused'
       RETURNING *`,
      [sessionId],
    );
    return result.rows[0];
  }

  async findRecentInterrupts(
    sessionId: string,
    limit = 20,
  ): Promise<InterruptEventRow[]> {
    const result = await this.query<InterruptEventRow>(
      `SELECT id, attempt_number, question_index, reasons, created_at
       FROM session_interrupt_events
       WHERE session_id = $1
       ORDER BY created_at DESC
       LIMIT $2`,
      [sessionId, limit],
    );
    return result.rows;
  }

  async createCompletedEvaluationRun(
    client: PoolClient,
    sessionId: string,
  ): Promise<string | null> {
    const result = await this.queryWith<{ id: string }>(
      client,
      `WITH inserted AS (
         INSERT INTO evaluation_runs (session_id, status, started_at, completed_at)
         SELECT $1, 'completed', NOW(), NOW()
         WHERE NOT EXISTS (
           SELECT 1 FROM evaluation_runs
           WHERE session_id = $1 AND status = 'completed'
         )
         RETURNING id
       )
       SELECT id FROM inserted
       UNION ALL
       SELECT id FROM evaluation_runs
       WHERE session_id = $1 AND status = 'completed'
       LIMIT 1`,
      [sessionId],
    );
    return result.rows[0]?.id ?? null;
  }

  async upsertEvaluationResult(
    client: PoolClient,
    input: {
      runId: string;
      sessionId: string;
      questionIndex: number;
      score: number;
      feedback: unknown;
    },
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
        JSON.stringify(input.feedback ?? {}),
      ],
    );
  }

  async markCampaignCompleted(
    client: PoolClient,
    sessionId: string,
  ): Promise<void> {
    await this.queryWith(
      client,
      `UPDATE invites SET status = 'COMPLETED'
       WHERE session_id = $1 AND status = 'IN_PROGRESS'`,
      [sessionId],
    );
    await this.queryWith(
      client,
      `UPDATE campaign_candidates cc SET status = 'COMPLETED'
       FROM interview_sessions s
       WHERE s.id = $1
         AND cc.campaign_id = s.campaign_id
         AND cc.candidate_id = s.candidate_id`,
      [sessionId],
    );
  }

  async hasValidConsent(
    clientOrPool: PoolClient | null,
    sessionId: string,
    userId: string,
  ): Promise<{ valid: boolean; acceptedAt: Date | null }> {
    const sql = `SELECT mic, camera, screen, llm_processing, accepted_at
                 FROM consents
                 WHERE session_id = $1 AND user_id = $2`;
    const row = clientOrPool
      ? await this.queryOneWith<{
          mic: boolean;
          camera: boolean;
          screen: boolean;
          llm_processing: boolean;
          accepted_at: Date;
        }>(clientOrPool, sql, [sessionId, userId])
      : await this.queryOne<{
          mic: boolean;
          camera: boolean;
          screen: boolean;
          llm_processing: boolean;
          accepted_at: Date;
        }>(sql, [sessionId, userId]);
    const valid = !!(
      row &&
      row.mic &&
      row.camera &&
      row.screen &&
      row.llm_processing
    );
    return { valid, acceptedAt: valid && row ? row.accepted_at : null };
  }
}
