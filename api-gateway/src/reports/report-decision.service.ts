import { BadRequestException, Injectable } from '@nestjs/common';
import { DatabaseService, TransactionManager } from '../database';
import {
  DECISION_NOTE_MAX,
  DECISION_NOTE_MIN,
  HR_DECISIONS,
  type HrDecision,
} from './dto';
import { ReportAccessService } from './report-access.service';

export interface DecisionView {
  id: string;
  decision: HrDecision;
  note: string | null;
  decided_by: string | null;
  decided_at: Date;
}

export interface DecisionState {
  current: DecisionView | null;
  /** Newest first, including the current one. */
  history: DecisionView[];
}

const HISTORY_LIMIT = 20;

/**
 * HR hiring decision on a finished report. The AI report is advice; this is the
 * person's call. Every change appends a row (nothing is overwritten) and writes
 * an audit row in the same transaction. A rejection needs a written reason so
 * it can be explained to the candidate and to an auditor later.
 */
@Injectable()
export class ReportDecisionService {
  constructor(
    private readonly db: DatabaseService,
    private readonly tx: TransactionManager,
    private readonly access: ReportAccessService,
  ) {}

  async get(
    userId: string,
    sessionId: string,
    viewer: { platformAdmin?: boolean } = {},
  ): Promise<DecisionState> {
    await this.access.load(userId, sessionId, {
      platformAdmin: viewer.platformAdmin,
      operation: 'decision_review',
    });
    const result = await this.db.query<DecisionView>(
      `SELECT d.id, d.decision, d.note, u.email AS decided_by, d.decided_at
       FROM hr_decisions d
       LEFT JOIN users u ON u.id = d.decided_by
       WHERE d.session_id = $1
       ORDER BY d.decided_at DESC, d.id
       LIMIT $2`,
      [sessionId, HISTORY_LIMIT],
    );
    return { current: result.rows[0] ?? null, history: result.rows };
  }

  async set(
    userId: string,
    sessionId: string,
    input: { decision: HrDecision; note?: string },
  ): Promise<DecisionView> {
    if (!(HR_DECISIONS as readonly string[]).includes(input.decision)) {
      throw new BadRequestException(
        `decision must be one of ${HR_DECISIONS.join(', ')}`,
      );
    }
    const note = (input.note ?? '').trim();
    if (note.length > DECISION_NOTE_MAX) {
      throw new BadRequestException(
        `note must be at most ${DECISION_NOTE_MAX} characters`,
      );
    }
    if (input.decision === 'reject' && note.length < DECISION_NOTE_MIN) {
      throw new BadRequestException(
        `a rejection needs a reason of at least ${DECISION_NOTE_MIN} characters`,
      );
    }

    // Membership only (no platform-admin bypass): deciding is a recruiter's act.
    const { organizationId } = await this.access.assertReportReady(
      userId,
      sessionId,
    );

    const row = await this.tx.execute(async (client) => {
      const inserted = await client.query<DecisionView>(
        `INSERT INTO hr_decisions (session_id, decision, note, decided_by)
         VALUES ($1, $2, $3, $4)
         RETURNING id, decision, note, decided_at, NULL::text AS decided_by`,
        [sessionId, input.decision, note || null, userId],
      );
      const created = inserted.rows[0];
      await client.query(
        `INSERT INTO audit_logs
           (organization_id, actor_user_id, action, entity_type, entity_id, payload)
         VALUES ($1, $2, 'hr_decision_set', 'interview_session', $3, $4::jsonb)`,
        [
          organizationId,
          userId,
          sessionId,
          JSON.stringify({
            decision_id: created.id,
            decision: input.decision,
            has_note: note.length > 0,
          }),
        ],
      );
      return created;
    });

    const actor = await this.db.query<{ email: string }>(
      `SELECT email FROM users WHERE id = $1`,
      [userId],
    );
    return { ...row, decided_by: actor.rows[0]?.email ?? null };
  }
}
