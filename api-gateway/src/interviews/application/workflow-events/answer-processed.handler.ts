import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  AnswerSubmissionRepository,
  InterviewQARepository,
  TransactionManager,
} from '../../../database';
import { PermanentConsumerError } from '../../../kafka';
import {
  WORKFLOW_REALTIME_NOTIFIER,
  type WorkflowRealtimeNotifier,
} from '../../session-realtime.notifier';
import {
  isKnownAnswerProcessedStatus,
  isNonAnswerAction,
  toAnswerStartMs,
  type AnswerProcessedEvent,
} from '../../domain/workflow-events';

/**
 * Closes the durable submission with the workflow's receipt and promotes an
 * accepted answer into interview_qa in one transaction, then notifies the
 * candidate (DB -> notify).
 */
@Injectable()
export class AnswerProcessedHandler {
  private readonly logger = new Logger(AnswerProcessedHandler.name);

  constructor(
    @Inject(WORKFLOW_REALTIME_NOTIFIER)
    private readonly realtime: WorkflowRealtimeNotifier,
    private readonly submissions: AnswerSubmissionRepository,
    private readonly qa: InterviewQARepository,
    private readonly tx: TransactionManager,
  ) {}

  async handle(event: AnswerProcessedEvent): Promise<void> {
    if (!event.sessionId || !event.submissionId || !event.turnId) {
      this.logger.warn(
        'Received answer_processed event without sessionId/submissionId/turnId',
      );
      return;
    }
    if (!isKnownAnswerProcessedStatus(event.status)) {
      this.logger.warn(
        `Received answer_processed event with invalid status ${String(event.status)}`,
      );
      return;
    }
    const row = await this.tx.execute(async (client) => {
      const receipt = await this.submissions.recordWorkflowReceipt(
        {
          sessionId: event.sessionId,
          submissionId: event.submissionId,
          workflowStatus: event.status,
          appliedAction: event.appliedAction,
        },
        client,
      );
      if (!receipt || event.status !== 'accepted' || receipt.qa_id)
        return receipt;
      // "Can you repeat the question?" / "let me think" is not an answer:
      // the workflow did not score it, so it stays out of the transcript.
      if (isNonAnswerAction(event.appliedAction)) return receipt;

      // Temporal's receipt is the only promotion authority. A stale row never
      // reaches interview_qa, and a mismatched receipt aborts atomically.
      if (receipt.turn_id !== event.turnId) {
        throw new PermanentConsumerError(
          `answer_processed turn mismatch for submission ${event.submissionId}`,
        );
      }
      const qa = await this.qa.upsertAnswer(
        {
          sessionId: receipt.session_id,
          questionIndex: receipt.question_index,
          questionText: receipt.question_text,
          answerText: receipt.answer_text,
          answerAudioPath: receipt.answer_audio_path,
          answerStartMs: toAnswerStartMs(receipt.answer_start_ms),
        },
        client,
      );
      await this.submissions.attachQAForSession(
        client,
        receipt.session_id,
        receipt.submission_id,
        qa.id,
      );
      return { ...receipt, qa_id: qa.id };
    });
    if (!row) {
      // Terminal receipt replays are harmless; missing rows can occur during
      // a rolling deployment before the Gateway starts writing durable rows.
      this.logger.debug(
        `Ignoring unmatched/terminal answer_processed receipt session=${event.sessionId} submission=${event.submissionId}`,
      );
      return;
    }
    this.realtime.sendTurnProcessed(row.user_id, {
      sessionId: row.session_id,
      submissionId: row.submission_id,
      turnId: row.turn_id,
      status: event.status,
      appliedAction: event.appliedAction,
    });
  }
}
