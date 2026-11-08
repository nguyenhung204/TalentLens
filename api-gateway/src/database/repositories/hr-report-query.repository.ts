import { Injectable } from '@nestjs/common';
import { BaseRepository } from '../base.repository';
import type {
  CampaignGroupRow,
  HrPageBounds,
  HrPageResult,
  HrReportFilter,
  HrReportRow,
  ReportSortKey,
} from '../types/hr-views.types';
import {
  andAll,
  buildReportWhere,
  campaignScope,
  fitBandSql,
  NEEDS_RE_EVALUATION_SQL,
  REPORT_FROM,
  REPORT_READY_SQL,
} from './hr-sql-fragments';

const REPORT_ORDER: Record<ReportSortKey, string> = {
  recent: 's.completed_at DESC NULLS LAST, s.created_at DESC, s.id',
  fit: 's.overall_score DESC NULLS LAST, s.id',
  name: 'lower(cand.full_name) ASC, s.id',
};

const REPORT_COLUMNS = `s.id AS session_id,
       cand.id AS candidate_id, cand.full_name, cand.email,
       c.id AS campaign_id, c.title AS campaign_title, c.status AS campaign_status,
       s.completed_at,
       'ready' AS report_status,
       pip.status AS pip_status,
       COALESCE(pip.error_message, job.last_error) AS pip_error,
       UPPER(integrity.integrity_tag) AS integrity_tag,
       integrity.final_trust_score::float8 AS final_trust_score,
       ${fitBandSql('s.overall_score')} AS fit_band,
       decision.decision AS hr_decision,
       ${NEEDS_RE_EVALUATION_SQL} AS needs_re_evaluation`;

/** HR report queue by organization: one row per report-ready session. */
@Injectable()
export class HrReportQueryRepository extends BaseRepository {
  async listPage(
    filter: HrReportFilter,
    bounds: HrPageBounds,
  ): Promise<HrPageResult<HrReportRow>> {
    const { where, values } = this.whereOf(filter);
    const total = await this.countWhere(where, values);
    const page = await this.query<HrReportRow>(
      `SELECT ${REPORT_COLUMNS}
       ${REPORT_FROM}
       WHERE ${where}
       ORDER BY ${REPORT_ORDER[filter.sort]}
       LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
      [...values, bounds.limit, bounds.offset],
    );
    return { items: page.rows, total };
  }

  /** Same COUNT as `listPage(...).total`. */
  async count(filter: HrReportFilter): Promise<number> {
    const { where, values } = this.whereOf(filter);
    return this.countWhere(where, values);
  }

  /** Campaign headers over report rows; only campaigns with a match. */
  async countByCampaign(
    filter: Omit<HrReportFilter, 'campaignId' | 'sort'>,
    bounds: HrPageBounds,
  ): Promise<HrPageResult<CampaignGroupRow>> {
    const values: unknown[] = [filter.organizationId];
    const match = andAll(buildReportWhere(filter, values));
    const grouped = `SELECT c.id AS campaign_id, c.title, c.status, c.expires_at,
              c.created_at,
              (COUNT(*) FILTER (WHERE ${match}))::int AS matching,
              COUNT(*)::int AS total
       ${REPORT_FROM}
       WHERE c.organization_id = $1 AND ${REPORT_READY_SQL}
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

  private whereOf(filter: HrReportFilter): {
    where: string;
    values: unknown[];
  } {
    const values: unknown[] = [filter.organizationId];
    const where = andAll([
      'c.organization_id = $1',
      REPORT_READY_SQL,
      campaignScope('s.campaign_id', filter.campaignId, values),
      ...buildReportWhere(filter, values),
    ]);
    return { where, values };
  }

  private async countWhere(where: string, values: unknown[]): Promise<number> {
    const result = await this.query<{ n: number }>(
      `SELECT COUNT(*)::int AS n
       ${REPORT_FROM}
       WHERE ${where}`,
      values,
    );
    return result.rows[0]?.n ?? 0;
  }
}
