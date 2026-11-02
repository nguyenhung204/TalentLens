import { Injectable } from '@nestjs/common';
import { BaseRepository } from '../base.repository';

export interface ReportListRow {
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
  integrity_tag: string | null;
  final_trust_score: number | null;
  overall_score: number | null;
  hr_decision: string | null;
  needs_re_evaluation: boolean;
}

export interface ReportAccessRow {
  id: string;
  organization_id: string | null;
  status: string;
  pip_status: string | null;
  job_status: string | null;
}

/**
 * Read models behind the HR report queue and report access checks.
 */
@Injectable()
export class ReportQueryRepository extends BaseRepository {
  /**
   * `tag`: NULL = all, 'NONE' = no integrity report yet, else exact tag.
   */
  async listForMember(
    userId: string,
    limit: number,
    offset: number,
    tag: string | null,
  ): Promise<ReportListRow[]> {
    const result = await this.query<ReportListRow>(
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

  /** Session visible to an organization member, or null. */
  async findForMember(
    sessionId: string,
    userId: string,
  ): Promise<ReportAccessRow | null> {
    return this.queryOne<ReportAccessRow>(
      `SELECT s.id, c.organization_id, s.status,
              pip.status AS pip_status,
              job.status AS job_status
       FROM interview_sessions s
       JOIN campaigns c ON c.id = s.campaign_id
       JOIN organization_members om ON om.org_id = c.organization_id
       LEFT JOIN interview_pip_media pip ON pip.session_id = s.id
       LEFT JOIN rich_media_jobs job ON job.session_id = s.id
       WHERE s.id = $1 AND om.user_id = $2
       GROUP BY s.id, c.organization_id, s.status, pip.status, job.status`,
      [sessionId, userId],
    );
  }

  /** Session lookup without a membership check (platform admin path). */
  async findForPlatformAdmin(
    sessionId: string,
  ): Promise<ReportAccessRow | null> {
    return this.queryOne<ReportAccessRow>(
      `SELECT s.id, c.organization_id, s.status, pip.status AS pip_status,
              job.status AS job_status
       FROM interview_sessions s
       LEFT JOIN campaigns c ON c.id = s.campaign_id
       LEFT JOIN interview_pip_media pip ON pip.session_id = s.id
       LEFT JOIN rich_media_jobs job ON job.session_id = s.id
       WHERE s.id = $1
       LIMIT 1`,
      [sessionId],
    );
  }
}
