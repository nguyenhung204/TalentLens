import { Injectable, Logger } from '@nestjs/common';
import { DatabaseService } from '../database';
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
    private readonly db: DatabaseService,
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
    const result = await this.db.query<ReportListItem>(
      `SELECT s.id AS session_id,
              candidate.id AS candidate_id,
              candidate.full_name,
              candidate.email,
              campaign.id AS campaign_id,
              campaign.title AS campaign_title,
              s.completed_at,
              pip.status AS pip_status,
              COALESCE(pip.error_message, job.last_error) AS pip_error,
              'ready' AS report_status,
              UPPER(integrity.integrity_tag) AS integrity_tag,
              integrity.final_trust_score::float8 AS final_trust_score,
              s.overall_score::float8 AS overall_score,
              decision.decision AS hr_decision,
              (s.transcript_corrected_at IS NOT NULL AND NOT EXISTS (
                 SELECT 1 FROM evaluation_runs AS run
                 WHERE run.session_id = s.id
                   AND run.run_trigger = 're_evaluation'
                   AND run.status = 'completed'
                   AND run.started_at >= s.transcript_corrected_at
               )) AS needs_re_evaluation
       FROM interview_sessions AS s
       JOIN campaigns AS campaign ON campaign.id = s.campaign_id
       JOIN candidates AS candidate ON candidate.id = s.candidate_id
       JOIN organization_members AS membership
         ON membership.org_id = campaign.organization_id
       LEFT JOIN interview_pip_media AS pip ON pip.session_id = s.id
       LEFT JOIN rich_media_jobs AS job ON job.session_id = s.id
       LEFT JOIN integrity_reports AS integrity ON integrity.session_id = s.id
       LEFT JOIN LATERAL (
         SELECT d.decision FROM hr_decisions AS d
         WHERE d.session_id = s.id
         ORDER BY d.decided_at DESC, d.id
         LIMIT 1
       ) AS decision ON TRUE
       WHERE membership.user_id = $1
         AND s.status = 'completed'
         AND (pip.status IN ('ready', 'failed') OR job.status = 'failed')
         AND (
           $4::text IS NULL
           OR ($4::text = 'NONE' AND integrity.integrity_tag IS NULL)
           OR UPPER(integrity.integrity_tag) = $4::text
         )
       ORDER BY s.completed_at DESC NULLS LAST, s.created_at DESC, s.id
       LIMIT $2 OFFSET $3`,
      [userId, limit, offset, tag],
    );
    return result.rows;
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

    const result = await this.db.query(
      `SELECT a.action, a.entity_type, a.created_at, a.payload,
              COALESCE(u.email, 'system') AS actor
       FROM audit_logs a
       LEFT JOIN users u ON u.id = a.actor_user_id
       WHERE a.entity_type = 'interview_session' AND a.entity_id = $1
       ORDER BY a.created_at DESC
       LIMIT 50`,
      [sessionId],
    );
    return { entries: result.rows as AuditEntry[] };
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
      await this.db.query(
        `INSERT INTO audit_logs
           (organization_id, actor_user_id, action, entity_type, entity_id, payload)
         SELECT $1, $2, 'report_viewed', 'interview_session', $3, '{}'::jsonb
         WHERE NOT EXISTS (
           SELECT 1 FROM audit_logs
           WHERE actor_user_id = $2
             AND action = 'report_viewed'
             AND entity_type = 'interview_session'
             AND entity_id = $3
             AND created_at > NOW() - ($4 || ' minutes')::interval
         )`,
        [organizationId, userId, sessionId, String(VIEW_DEDUPE_MINUTES)],
      );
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
