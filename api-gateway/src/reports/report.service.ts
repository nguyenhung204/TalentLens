import { Injectable, Logger } from '@nestjs/common';
import { AuditLogRepository, ReportQueryRepository } from '../database';
import { ReportAccessService } from './report-access.service';

/** Collapse repeated report opens by the same recruiter into one audit row. */
const VIEW_DEDUPE_MINUTES = 30;

export interface AuditEntry {
  actor: string;
  action: string;
  entity_type: string;
  created_at: Date;
  payload: Record<string, unknown>;
}

export interface ReportListItem {
  session_id: string;
  candidate_id: string;
  full_name: string;
  email: string;
  campaign_id: string;
  campaign_title: string;
  completed_at: Date | null;
  report_status: 'ready' | 'processing' | 'attention';
  pip_status: string | null;
  pip_error: string | null;
  /** GREEN | YELLOW | RED, or null while the integrity worker has not run. */
  integrity_tag: string | null;
  final_trust_score: number | null;
  /**
   * How well the interview fits the role (0-10), not a measure of the
   * candidate's ability; null until evaluation finished.
   */
  overall_score: number | null;
  /** Newest HR decision (shortlist | hold | reject), null while undecided. */
  hr_decision: string | null;
  /** Transcript edited after the last re-evaluation started. */
  needs_re_evaluation: boolean;
}

export const INTEGRITY_TAGS = ['GREEN', 'YELLOW', 'RED'] as const;
export type IntegrityTagFilter = (typeof INTEGRITY_TAGS)[number] | 'NONE';

const REPORT_LIST_DEFAULT_LIMIT = 500;
const REPORT_LIST_MAX_LIMIT = 1000;

function clampInt(
  value: number | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(value)));
}

@Injectable()
export class ReportService {
  private readonly logger = new Logger(ReportService.name);

  constructor(
    private readonly reports: ReportQueryRepository,
    private readonly auditLog: AuditLogRepository,
    private readonly access: ReportAccessService,
  ) {}

  /**
   * HR's report queue is deliberately session-based: candidates and jobs own
   * their own workflows, while this endpoint owns report readiness.
   */
  async listReports(
    userId: string,
    page: {
      limit?: number;
      offset?: number;
      integrityTag?: IntegrityTagFilter;
    } = {},
  ): Promise<ReportListItem[]> {
    // Optional pagination keeps the plain-array contract. Callers that send no
    // params get the newest REPORT_LIST_DEFAULT_LIMIT rows: a memory/latency
    // cap that is far above any real queue, since the frontend still looks
    // reports up by session id in this list.
    const limit = clampInt(
      page.limit,
      REPORT_LIST_DEFAULT_LIMIT,
      1,
      REPORT_LIST_MAX_LIMIT,
    );
    const offset = clampInt(page.offset, 0, 0, Number.MAX_SAFE_INTEGER);
    // $4: NULL = all, 'NONE' = no integrity report yet, else exact tag.
    const tag = page.integrityTag ?? null;
    return this.reports.listForMember(userId, limit, offset, tag);
  }

  /**
   * Audit trail for one session's HR report. Reading the report is itself an
   * auditable event, so the access is recorded (deduped per actor per window)
   * before the trail is returned.
   */
  async getSessionAudit(
    userId: string,
    sessionId: string,
    viewer: { platformAdmin?: boolean } = {},
  ): Promise<{ entries: AuditEntry[] }> {
    const { organizationId } = await this.access.assertReportReady(
      userId,
      sessionId,
      { platformAdmin: viewer.platformAdmin, operation: 'report_read' },
    );
    await this.recordReportViewed(organizationId, userId, sessionId);

    const entries = await this.auditLog.listForSession(sessionId);
    return { entries };
  }

  /**
   * One `report_viewed` row per actor per session per dedupe window, so the
   * trail stays readable instead of logging every re-render.
   */
  private async recordReportViewed(
    organizationId: string | null,
    userId: string,
    sessionId: string,
  ): Promise<void> {
    try {
      await this.auditLog.recordReportViewed({
        organizationId,
        actorUserId: userId,
        sessionId,
        dedupeMinutes: VIEW_DEDUPE_MINUTES,
      });
    } catch (error) {
      // Audit logging must never break report rendering.
      this.logger.warn(
        `Failed to record report_viewed session=${sessionId}: ${
          error instanceof Error ? error.message : 'unknown error'
        }`,
      );
    }
  }
}
