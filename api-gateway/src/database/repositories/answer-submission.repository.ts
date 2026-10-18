import { Injectable } from '@nestjs/common';
import { PoolClient } from 'pg';
import { BaseRepository } from '../base.repository';

export type AnswerSubmissionStatus =
  | 'pending'
  | 'delivering'
  | 'retry_wait'
  | 'signaled'
  | 'processed'
  | 'rejected';
export type WorkflowSubmissionStatus =
  | 'accepted'
  | 'duplicate'
  | 'STALE_TURN'
  | 'failed';

export interface AnswerSubmissionRow {
  id: string;
  session_id: string;
  user_id: string;
  submission_id: string;
  payload_hash: string;
  question_id: string;
  turn_id: string;
  question_index: number;
  question_text: string;
  answer_text: string;
  answer_audio_path: string | null;
  answer_duration_ms: number;
  answer_start_ms?: string | number | null;
  qa_id: string | null;
  status: AnswerSubmissionStatus;
  workflow_status: WorkflowSubmissionStatus | null;
  applied_action: string | null;
  signal_attempt_count: number;
  next_attempt_at: Date;
  last_signal_at: Date | null;
  lease_token: string | null;
  lease_expires_at: Date | null;
  processed_at: Date | null;
  error_message: string | null;
  created_at: Date;
  updated_at: Date;
}

export interface CreateAnswerSubmissionInput {
  sessionId: string;
  userId: string;
  submissionId: string;
  payloadHash: string;
  questionId: string;
  turnId: string;
  questionIndex: number;
  questionText: string;
  answerText: string;
  answerAudioPath?: string | null;
  answerDurationMs: number;
  /** Recording-clock ms when the mic opened for the answer (migration 48). */
  answerStartMs?: number | null;
}

/**
 * Persistence boundary for the answer write -> Temporal signal hand-off.
 * The unique key makes retries converge before they can mutate interview_qa.
 */
@Injectable()
export class AnswerSubmissionRepository extends BaseRepository {
  async createOrGet(
    client: PoolClient,
    input: CreateAnswerSubmissionInput,
  ): Promise<{ created: boolean; row: AnswerSubmissionRow }> {
    const inserted = await this.queryWith<AnswerSubmissionRow>(
      client,
      `INSERT INTO interview_answer_submissions (
         session_id, user_id, submission_id, payload_hash, question_id, turn_id,
         question_index, question_text, answer_text, answer_audio_path,
         answer_duration_ms, answer_start_ms
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
       ON CONFLICT (session_id, submission_id) DO NOTHING
       RETURNING *`,
      [
        input.sessionId,
        input.userId,
        input.submissionId,
        input.payloadHash,
        input.questionId,
        input.turnId,
        input.questionIndex,
        input.questionText,
        input.answerText,
        input.answerAudioPath ?? null,
        input.answerDurationMs,
        input.answerStartMs ?? null,
      ],
    );
    if (inserted.rows[0]) return { created: true, row: inserted.rows[0] };

    const existing = await this.queryOneWith<AnswerSubmissionRow>(
      client,
      `SELECT * FROM interview_answer_submissions
       WHERE session_id = $1 AND submission_id = $2
       FOR UPDATE`,
      [input.sessionId, input.submissionId],
    );
    if (!existing) {
      throw new Error('answer submission conflict row disappeared');
    }
    return { created: false, row: existing };
  }

  async attachQAForSession(
    client: PoolClient,
    sessionId: string,
    submissionId: string,
    qaId: string,
  ): Promise<void> {
    await this.queryWith(
      client,
      `UPDATE interview_answer_submissions
       SET qa_id = $3, updated_at = NOW()
       WHERE session_id = $1 AND submission_id = $2`,
      [sessionId, submissionId, qaId],
    );
  }

  /** Stage an artifact under its exact conversational turn. */
  async recordAudioPathForTurn(
    sessionId: string,
    turnId: string,
    audioPath: string,
  ): Promise<AnswerSubmissionRow | null> {
    return this.queryOne<AnswerSubmissionRow>(
      `UPDATE interview_answer_submissions
       SET answer_audio_path = $3, updated_at = NOW()
       WHERE session_id = $1 AND turn_id = $2 AND status <> 'rejected'
       RETURNING *`,
      [sessionId, turnId, audioPath],
    );
  }

  async findById(id: string): Promise<AnswerSubmissionRow | null> {
    return this.queryOne<AnswerSubmissionRow>(
      'SELECT * FROM interview_answer_submissions WHERE id = $1',
      [id],
    );
  }

  async findBySessionAndSubmissionForUser(
    sessionId: string,
    submissionId: string,
    userId: string,
  ): Promise<AnswerSubmissionRow | null> {
    return this.queryOne<AnswerSubmissionRow>(
      `SELECT * FROM interview_answer_submissions
       WHERE session_id = $1 AND submission_id = $2 AND user_id = $3`,
      [sessionId, submissionId, userId],
    );
  }

  /**
   * Claim a bounded delivery lease.  The caller must commit immediately
   * before making any network call: locks are only for choosing/marking rows,
   * never for waiting on Temporal.
   */
  async claimForDelivery(
    client: PoolClient,
    batchSize: number,
    leaseSeconds: number,
  ): Promise<AnswerSubmissionRow[]> {
    const result = await this.queryWith<AnswerSubmissionRow>(
      client,
      `WITH candidates AS (
         SELECT id
         FROM interview_answer_submissions
         WHERE (
           status IN ('pending', 'retry_wait') AND next_attempt_at <= NOW()
         ) OR (
           status = 'signaled'
           AND last_signal_at <= NOW() - INTERVAL '90 seconds'
         ) OR (
           status = 'delivering'
           AND lease_expires_at <= NOW()
         )
         ORDER BY next_attempt_at ASC, created_at ASC
         LIMIT $1
         FOR UPDATE SKIP LOCKED
       )
       UPDATE interview_answer_submissions AS submission
       SET status = 'delivering',
           lease_token = gen_random_uuid(),
           lease_expires_at = NOW() + ($2 * INTERVAL '1 second'),
           signal_attempt_count = submission.signal_attempt_count + 1,
           updated_at = NOW()
       FROM candidates
       WHERE submission.id = candidates.id
       RETURNING submission.*`,
      [batchSize, leaseSeconds],
    );
    return result.rows;
  }

  /** Returns false when a receipt/another lease won the race. */
  async markSignaled(id: string, leaseToken: string): Promise<boolean> {
    const result = await this.query<AnswerSubmissionRow>(
      `UPDATE interview_answer_submissions
       SET status = 'signaled', last_signal_at = NOW(),
           next_attempt_at = NOW() + INTERVAL '90 seconds',
           lease_token = NULL, lease_expires_at = NULL,
           error_message = NULL, updated_at = NOW()
       WHERE id = $1
         AND status = 'delivering'
         AND lease_token = $2
       RETURNING *`,
      [id, leaseToken],
    );
    return Boolean(result.rows[0]);
  }

  /**
   * gRPC failure is an uncertain result: Temporal may have accepted the
   * signal before the connection failed.  Keep that fact explicit in
   * retry_wait; a new lease can redeliver safely using submission_id.
   */
  async markRetryWait(
    id: string,
    leaseToken: string,
    attemptCount: number,
    errorMessage: string,
  ): Promise<boolean> {
    const backoffMs = Math.min(60_000, 1_000 * 2 ** Math.min(attemptCount, 6));
    const result = await this.query<AnswerSubmissionRow>(
      `UPDATE interview_answer_submissions
       SET status = 'retry_wait',
           lease_token = NULL, lease_expires_at = NULL,
           next_attempt_at = NOW() + ($3 * INTERVAL '1 millisecond'),
           error_message = $4, updated_at = NOW()
       WHERE id = $1
         AND status = 'delivering'
         AND lease_token = $2
       RETURNING *`,
      [id, leaseToken, backoffMs, errorMessage.slice(0, 2000)],
    );
    return Boolean(result.rows[0]);
  }

  async recordWorkflowReceipt(
    input: {
      sessionId: string;
      submissionId: string;
      workflowStatus: WorkflowSubmissionStatus;
      appliedAction?: string;
    },
    client?: PoolClient,
  ): Promise<AnswerSubmissionRow | null> {
    const terminalStatus: AnswerSubmissionStatus =
      input.workflowStatus === 'STALE_TURN' || input.workflowStatus === 'failed'
        ? 'rejected'
        : 'processed';
    const result = client
      ? await this.queryWith<AnswerSubmissionRow>(
          client,
          `UPDATE interview_answer_submissions
       SET status = $3, workflow_status = $4, applied_action = $5,
           processed_at = NOW(), updated_at = NOW(), error_message = NULL,
           lease_token = NULL, lease_expires_at = NULL
       WHERE session_id = $1 AND submission_id = $2
         AND status NOT IN ('processed', 'rejected')
       RETURNING *`,
          [
            input.sessionId,
            input.submissionId,
            terminalStatus,
            input.workflowStatus,
            input.appliedAction ?? null,
          ],
        )
      : await this.query<AnswerSubmissionRow>(
          `UPDATE interview_answer_submissions
       SET status = $3, workflow_status = $4, applied_action = $5,
           processed_at = NOW(), updated_at = NOW(), error_message = NULL,
           lease_token = NULL, lease_expires_at = NULL
       WHERE session_id = $1 AND submission_id = $2
         AND status NOT IN ('processed', 'rejected')
       RETURNING *`,
          [
            input.sessionId,
            input.submissionId,
            terminalStatus,
            input.workflowStatus,
            input.appliedAction ?? null,
          ],
        );
    return result.rows[0] ?? null;
  }
}
