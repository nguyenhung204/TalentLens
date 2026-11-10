import { Injectable } from '@nestjs/common';
import { BaseRepository } from '../base.repository';
import type {
  CampaignGroupRow,
  CandidateSortKey,
  HrCandidateFilter,
  HrCandidateRow,
  HrPageBounds,
  HrPageResult,
  HrStageCounts,
} from '../types/hr-views.types';
import {
  andAll,
  buildCandidateWhere,
  CANDIDATE_FROM,
  CANDIDATE_ORG_SCOPE_SQL,
  campaignScope,
  FIT_BAND_SQL,
  INVITE_STATE_SQL,
  REPORT_MEDIA_JOINS,
  REPORT_READY_SQL,
  STAGE_INTERVIEWED_SQL,
  STAGE_INVITED_SQL,
  STAGE_REPORTED_SQL,
  STAGE_STARTED_SQL,
} from './hr-sql-fragments';

/** Every ORDER BY ends with the unique key so offset pages never overlap. */
const CANDIDATE_ORDER: Record<CandidateSortKey, string> = {
  recent: 'cc.created_at DESC, cc.id DESC',
  name: 'lower(cand.full_name) ASC, cc.id',
  fit: 'ls.overall_score DESC NULLS LAST, cc.id',
  expiry: 'inv.expires_at ASC NULLS LAST, cc.id',
};

const CANDIDATE_COLUMNS = `cc.id AS campaign_candidate_id,
       cand.id AS candidate_id, cand.full_name, cand.email, cand.phone,
       c.id AS campaign_id, c.title AS campaign_title,
       c.status AS campaign_status, c.expires_at AS campaign_expires_at,
       lower(cc.status) AS status,
       cc.cv_document_id, cv.original_filename AS cv_filename,
       inv.id AS invite_id, inv.token AS invite_token, inv.status AS invite_status,
       ${INVITE_STATE_SQL} AS invite_state,
       inv.expires_at AS invite_expires_at,
       lm.status AS last_mail_status, lm.created_at AS last_mail_at,
       COALESCE(ls.id, invs.id) AS session_id,
       COALESCE(ls.status, invs.status) AS session_status,
       ls.completed_at,
       ${FIT_BAND_SQL} AS fit_band,
       (ls.id IS NOT NULL AND EXISTS (
         SELECT 1 FROM interview_sessions s
         ${REPORT_MEDIA_JOINS}
         WHERE s.id = ls.id AND ${REPORT_READY_SQL}
       )) AS report_ready,
       lsd.decision AS hr_decision,
       cc.created_at`;

/** Joins only needed to render a page (not to filter or count). */
const CANDIDATE_PAGE_JOINS = `LEFT JOIN cv_documents cv ON cv.id = cc.cv_document_id
LEFT JOIN interview_sessions invs ON invs.id = inv.session_id
LEFT JOIN LATERAL (
  SELECT d.status, d.created_at FROM email_deliveries d
  WHERE d.invite_id = inv.id
  ORDER BY d.created_at DESC, d.id DESC
  LIMIT 1
) lm ON TRUE
LEFT JOIN LATERAL (
  SELECT hd.decision FROM hr_decisions hd
  WHERE hd.session_id = ls.id
  ORDER BY hd.decided_at DESC, hd.id
  LIMIT 1
) lsd ON TRUE`;

/**
 * HR read model over `campaign_candidates`: one row per candidate in a
 * campaign, scoped to one organization.
 */
@Injectable()
export class HrCandidateQueryRepository extends BaseRepository {
  async listPage(
    filter: HrCandidateFilter,
    bounds: HrPageBounds,
  ): Promise<HrPageResult<HrCandidateRow>> {
    const values: unknown[] = [filter.organizationId, filter.now];
    const where = andAll([
      CANDIDATE_ORG_SCOPE_SQL,
      campaignScope('cc.campaign_id', filter.campaignId, values),
      ...buildCandidateWhere(filter, values),
    ]);
    const total = await this.countWhere(where, values);
    const page = await this.query<HrCandidateRow>(
      `SELECT ${CANDIDATE_COLUMNS}
       ${CANDIDATE_FROM}
       ${CANDIDATE_PAGE_JOINS}
       WHERE ${where}
       ORDER BY ${CANDIDATE_ORDER[filter.sort]}
       LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
      [...values, bounds.limit, bounds.offset],
    );
    return { items: page.rows, total };
  }

  /** Same COUNT as `listPage(...).total`. */
  async count(filter: HrCandidateFilter): Promise<number> {
    const values: unknown[] = [filter.organizationId, filter.now];
    const where = andAll([
      CANDIDATE_ORG_SCOPE_SQL,
      campaignScope('cc.campaign_id', filter.campaignId, values),
      ...buildCandidateWhere(filter, values),
    ]);
    return this.countWhere(where, values);
  }

  /**
   * Campaign headers with `matching` (rows passing the filter) and `total`
   * (all rows of the campaign); only campaigns with a match.
   */
  async countByCampaign(
    filter: Omit<HrCandidateFilter, 'campaignId' | 'sort'>,
    bounds: HrPageBounds,
  ): Promise<HrPageResult<CampaignGroupRow>> {
    const values: unknown[] = [filter.organizationId, filter.now];
    const match = andAll(buildCandidateWhere(filter, values));
    const grouped = `SELECT c.id AS campaign_id, c.title, c.status, c.expires_at,
              c.created_at,
              (COUNT(*) FILTER (WHERE ${match}))::int AS matching,
              COUNT(*)::int AS total
       ${CANDIDATE_FROM}
       WHERE ${CANDIDATE_ORG_SCOPE_SQL}
       GROUP BY c.id
       HAVING COUNT(*) FILTER (WHERE ${match}) > 0`;
    const totalResult = await this.query<{ n: number }>(
      `SELECT COUNT(*)::int AS n FROM (${grouped}) g`,
      values,
    );
    const page = await this.query<CampaignGroupRow>(
      `SELECT g.campaign_id, g.title, g.status, g.expires_at, g.matching, g.total
       FROM (${grouped}) g
       ORDER BY (g.status = 'published') DESC, g.created_at DESC, g.campaign_id
       LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
      [...values, bounds.limit, bounds.offset],
    );
    return { items: page.rows, total: totalResult.rows[0]?.n ?? 0 };
  }

  /**
   * Funnel in one pass; each bucket uses the same predicate as
   * `listPage({ stage })`, so it equals that list's total.
   */
  async countStages(
    organizationId: string,
    campaignId: string | null,
    now: Date,
  ): Promise<HrStageCounts> {
    const values: unknown[] = [organizationId, now];
    const where = andAll([
      CANDIDATE_ORG_SCOPE_SQL,
      campaignScope('cc.campaign_id', campaignId, values),
    ]);
    const result = await this.query<HrStageCounts>(
      `SELECT COUNT(*)::int AS candidates,
              (COUNT(*) FILTER (WHERE ${STAGE_INVITED_SQL}))::int AS invited,
              (COUNT(*) FILTER (WHERE ${STAGE_STARTED_SQL}))::int AS started,
              (COUNT(*) FILTER (WHERE ${STAGE_INTERVIEWED_SQL}))::int AS interviewed,
              (COUNT(*) FILTER (WHERE ${STAGE_REPORTED_SQL}))::int AS reported
       ${CANDIDATE_FROM}
       WHERE ${where}`,
      values,
    );
    return result.rows[0];
  }

  private async countWhere(where: string, values: unknown[]): Promise<number> {
    const result = await this.query<{ n: number }>(
      `SELECT COUNT(*)::int AS n
       ${CANDIDATE_FROM}
       WHERE ${where}`,
      values,
    );
    return result.rows[0]?.n ?? 0;
  }
}
