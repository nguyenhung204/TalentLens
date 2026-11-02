import { BadRequestException, Injectable } from '@nestjs/common';
import {
  AuditLogRepository,
  HrDecisionRepository,
  TransactionManager,
  UserRepository,
} from '../database';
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
    private readonly decisions: HrDecisionRepository,
    private readonly auditLog: AuditLogRepository,
    private readonly users: UserRepository,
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
    const history = (await this.decisions.listForSession(
      sessionId,
      HISTORY_LIMIT,
    )) as DecisionView[];
    return { current: history[0] ?? null, history };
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
      const created = (await this.decisions.insert(client, {
        sessionId,
        decision: input.decision,
        note: note || null,
        decidedBy: userId,
      })) as DecisionView;
      await this.auditLog.insertSessionAudit(client, {
        organizationId,
        actorUserId: userId,
        action: 'hr_decision_set',
        sessionId,
        payload: {
          decision_id: created.id,
          decision: input.decision,
          has_note: note.length > 0,
        },
      });
      return created;
    });

    const email = await this.users.findEmailById(userId);
    return { ...row, decided_by: email };
  }
}
