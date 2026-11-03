import { Injectable, NotFoundException } from '@nestjs/common';
import { AnswerSubmissionRepository } from '../../database';
import { AnswerSubmissionRecovery } from '../interfaces';

/**
 * WebSocket receipts are only a low-latency hint. This is the durable source of
 * truth after reload/reconnect, scoped to the submission owner so a candidate
 * cannot inspect another session's turn.
 */
@Injectable()
export class GetAnswerSubmissionUseCase {
  constructor(private readonly submissions: AnswerSubmissionRepository) {}

  async execute(
    userId: string,
    sessionId: string,
    submissionId: string,
  ): Promise<AnswerSubmissionRecovery> {
    const row = await this.submissions.findBySessionAndSubmissionForUser(
      sessionId,
      submissionId,
      userId,
    );
    if (!row) throw new NotFoundException('Answer submission not found');
    return {
      submission_id: row.submission_id,
      question_id: row.question_id,
      turn_id: row.turn_id,
      question_index: row.question_index,
      qa_id: row.qa_id,
      status: row.status,
      workflow_status: row.workflow_status,
      applied_action: row.applied_action,
      error_message: row.error_message,
      updated_at: row.updated_at,
    };
  }
}
