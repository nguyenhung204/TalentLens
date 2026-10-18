import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DatabaseService, TransactionManager } from '../database';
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
    private readonly db: DatabaseService,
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
      const current = await client.query<{ answer_text: string | null }>(
        `SELECT answer_text FROM interview_qa
         WHERE session_id = $1 AND question_index = $2
         FOR UPDATE`,
        [sessionId, questionIndex],
      );
      if (current.rowCount === 0) {
        throw new NotFoundException(
          `Question ${questionIndex} not found in session ${sessionId}`,
        );
      }
      const previous = current.rows[0].answer_text;
      if ((previous ?? '').trim() === text) {
        throw new BadRequestException('Corrected text is unchanged');
      }

      const inserted = await client.query<TranscriptCorrectionView>(
        `INSERT INTO transcript_corrections
           (session_id, question_index, previous_text, corrected_text, reason, corrected_by)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING id, question_index, previous_text, corrected_text, reason,
                   corrected_at, NULL::text AS corrected_by`,
        [sessionId, questionIndex, previous, text, reason, userId],
      );
      await client.query(
        `UPDATE interview_qa
         SET answer_text = $3,
             answer_text_corrected_at = NOW(),
             answer_text_corrected_by = $4
         WHERE session_id = $1 AND question_index = $2`,
        [sessionId, questionIndex, text, userId],
      );
      await client.query(
        `UPDATE interview_sessions SET transcript_corrected_at = NOW()
         WHERE id = $1`,
        [sessionId],
      );
      const row = inserted.rows[0];
      // Transcript text stays in transcript_corrections; the audit payload
      // references it so the log carries no candidate speech.
      await client.query(
        `INSERT INTO audit_logs
           (organization_id, actor_user_id, action, entity_type, entity_id, payload)
         VALUES ($1, $2, 'transcript_corrected', 'interview_session', $3, $4::jsonb)`,
        [
          organizationId,
          userId,
          sessionId,
          JSON.stringify({
            correction_id: row.id,
            question_index: questionIndex,
            reason,
            previous_length: (previous ?? '').length,
            corrected_length: text.length,
          }),
        ],
      );
      return row;
    });

    const actor = await this.db.query<{ email: string }>(
      `SELECT email FROM users WHERE id = $1`,
      [userId],
    );
    return {
      correction: { ...correction, corrected_by: actor.rows[0]?.email ?? null },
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
    const [corrections, session, run] = await Promise.all([
      this.db.query<TranscriptCorrectionView>(
        `SELECT tc.id, tc.question_index, tc.previous_text, tc.corrected_text,
                tc.reason, tc.corrected_at, u.email AS corrected_by
         FROM transcript_corrections tc
         LEFT JOIN users u ON u.id = tc.corrected_by
         WHERE tc.session_id = $1
         ORDER BY tc.question_index, tc.corrected_at, tc.id`,
        [sessionId],
      ),
      this.db.query<{ transcript_corrected_at: Date | null }>(
        `SELECT transcript_corrected_at FROM interview_sessions WHERE id = $1`,
        [sessionId],
      ),
      this.db.query<ReEvaluationView>(
        `SELECT r.id AS run_id, r.status, r.started_at, r.completed_at,
                r.error_message, u.email AS requested_by
         FROM evaluation_runs r
         LEFT JOIN users u ON u.id = r.requested_by
         WHERE r.session_id = $1 AND r.run_trigger = 're_evaluation'
         ORDER BY r.created_at DESC
         LIMIT 1`,
        [sessionId],
      ),
    ]);
    const correctedAt = session.rows[0]?.transcript_corrected_at ?? null;
    const latest = run.rows[0] ?? null;
    return {
      corrections: corrections.rows,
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
