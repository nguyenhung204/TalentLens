import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  AuditLogRepository,
  EvaluationRunRepository,
  TranscriptCorrectionRepository,
  TransactionManager,
  UserRepository,
} from '../database';
import {
  CORRECTION_REASON_MAX,
  CORRECTION_REASON_MIN,
  TRANSCRIPT_TEXT_MAX,
} from './dto';
import { ReportAccessService } from './report-access.service';

export interface TranscriptCorrectionView {
  id: string;
  question_index: number;
  previous_text: string | null;
  corrected_text: string;
  reason: string;
  corrected_by: string | null;
  corrected_at: Date;
}

export type ReEvaluationState = 'running' | 'completed' | 'failed';

export interface ReEvaluationView {
  run_id: string;
  status: ReEvaluationState;
  started_at: Date | null;
  completed_at: Date | null;
  error_message: string | null;
  requested_by: string | null;
}

export interface TranscriptReview {
  corrections: TranscriptCorrectionView[];
  transcript_corrected_at: Date | null;
  needs_re_evaluation: boolean;
  re_evaluation: ReEvaluationView | null;
}

export interface CorrectionResult {
  correction: TranscriptCorrectionView;
  needs_re_evaluation: true;
}

/** Collapse whitespace runs a textarea may introduce; keep line breaks. */
export function normalizeTranscriptText(value: string): string {
  return value
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * HR transcript corrections. Every edit appends a `transcript_corrections`
 * row with the text it replaced, updates the live answer, marks the report as
 * needing re-evaluation and writes an audit row — all in one transaction.
 */
@Injectable()
export class TranscriptCorrectionService {
  constructor(
    private readonly corrections: TranscriptCorrectionRepository,
    private readonly runs: EvaluationRunRepository,
    private readonly auditLog: AuditLogRepository,
    private readonly users: UserRepository,
    private readonly tx: TransactionManager,
    private readonly access: ReportAccessService,
  ) {}

  async correctAnswer(
    userId: string,
    sessionId: string,
    questionIndex: number,
    input: { text: string; reason: string },
  ): Promise<CorrectionResult> {
    if (!Number.isInteger(questionIndex) || questionIndex < 0) {
      throw new BadRequestException(
        'questionIndex must be a non-negative integer',
      );
    }
    const text = normalizeTranscriptText(input.text ?? '');
    const reason = (input.reason ?? '').trim();
    if (text.length === 0 || text.length > TRANSCRIPT_TEXT_MAX) {
      throw new BadRequestException(
        `text must be 1-${TRANSCRIPT_TEXT_MAX} characters`,
      );
    }
    if (
      reason.length < CORRECTION_REASON_MIN ||
      reason.length > CORRECTION_REASON_MAX
    ) {
      throw new BadRequestException(
        `reason must be ${CORRECTION_REASON_MIN}-${CORRECTION_REASON_MAX} characters`,
      );
    }

    const { organizationId } = await this.access.assertReportReady(
      userId,
      sessionId,
    );

    const correction = await this.tx.execute(async (client) => {
      const current = await this.corrections.lockAnswer(
        client,
        sessionId,
        questionIndex,
      );
      if (!current) {
        throw new NotFoundException(
          `Question ${questionIndex} not found in session ${sessionId}`,
        );
      }
      const previous = current.answer_text;
      if ((previous ?? '').trim() === text) {
        throw new BadRequestException('Corrected text is unchanged');
      }

      const row = await this.corrections.insert(client, {
        sessionId,
        questionIndex,
        previousText: previous,
        correctedText: text,
        reason,
        correctedBy: userId,
      });
      await this.corrections.updateAnswerText(
        client,
        sessionId,
        questionIndex,
        text,
        userId,
      );
      await this.corrections.markSessionCorrected(client, sessionId);
      // Transcript text stays in transcript_corrections; the audit payload
      // references it so the log carries no candidate speech.
      await this.auditLog.insertSessionAudit(client, {
        organizationId,
        actorUserId: userId,
        action: 'transcript_corrected',
        sessionId,
        payload: {
          correction_id: row.id,
          question_index: questionIndex,
          reason,
          previous_length: (previous ?? '').length,
          corrected_length: text.length,
        },
      });
      return row;
    });

    const email = await this.users.findEmailById(userId);
    return {
      correction: { ...correction, corrected_by: email },
      needs_re_evaluation: true,
    };
  }

  async getReview(
    userId: string,
    sessionId: string,
    viewer: { platformAdmin?: boolean } = {},
  ): Promise<TranscriptReview> {
    await this.access.load(userId, sessionId, {
      platformAdmin: viewer.platformAdmin,
      operation: 'transcript_review',
    });
    const [corrections, correctedAt, run] = await Promise.all([
      this.corrections.listForSession(sessionId),
      this.corrections.findSessionCorrectedAt(sessionId),
      this.runs.findLatestReEvaluation(sessionId),
    ]);
    const latest = (run as ReEvaluationView | null) ?? null;
    return {
      corrections,
      transcript_corrected_at: correctedAt,
      needs_re_evaluation: needsReEvaluation(correctedAt, latest),
      re_evaluation: latest,
    };
  }
}

/**
 * A correction made after the latest completed re-evaluation started is not
 * reflected in the scores yet.
 */
export function needsReEvaluation(
  correctedAt: Date | null,
  latest: Pick<ReEvaluationView, 'status' | 'started_at'> | null,
): boolean {
  if (!correctedAt) return false;
  if (!latest || latest.status !== 'completed' || !latest.started_at) {
    return true;
  }
  return (
    new Date(correctedAt).getTime() > new Date(latest.started_at).getTime()
  );
}
