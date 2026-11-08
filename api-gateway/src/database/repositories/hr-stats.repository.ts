import { Injectable } from '@nestjs/common';
import { BaseRepository } from '../base.repository';
import type {
  CampaignProgressRow,
  CvImportCampaignCount,
  DailyCompletedRow,
  FitBandValue,
} from '../types/hr-views.types';
import {
  CAMPAIGN_OPEN_SQL,
  FIT_BAND_SQL,
  LATEST_COMPLETED_SESSION_LATERAL,
  LATEST_INVITE_LATERAL,
  STAGE_INTERVIEWED_SQL,
  STAGE_INVITED_SQL,
  STAGE_REPORTED_SQL,
} from './hr-sql-fragments';

const CV_ATTENTION_SQL = `it.status IN ('failed', 'needs_review')`;

interface ProgressSqlRow extends Omit<CampaignProgressRow, 'fit'> {
  fit_low: number;
  fit_partial: number;
  fit_good: number;
  fit_strong: number;
}

/**
 * Dashboard-only aggregates. Counts that a list also shows (funnel, to-do
 * cards) come from the list repositories so the numbers stay equal.
 * `$1` = organization id, `$2` = request clock where a time predicate exists.
 */
@Injectable()
export class HrStatsRepository extends BaseRepository {
  /** CV import items that failed or need review. */
  async cvImportAttention(
    organizationId: string,
    campaignId: string | null,
  ): Promise<number> {
    const result = await this.query<{ n: number }>(
      `SELECT COUNT(*)::int AS n
       FROM cv_import_items it
       JOIN campaigns c ON c.id = it.campaign_id
       WHERE c.organization_id = $1 AND ${CV_ATTENTION_SQL}
         AND ($2::uuid IS NULL OR c.id = $2::uuid)`,
      [organizationId, campaignId],
    );
    return result.rows[0]?.n ?? 0;
  }

  /** Campaigns with the most CV import items needing attention. */
  async cvImportByCampaign(
    organizationId: string,
    campaignId: string | null,
    limit: number,
  ): Promise<CvImportCampaignCount[]> {
    const result = await this.query<CvImportCampaignCount>(
      `SELECT c.id AS campaign_id, c.title, COUNT(*)::int AS count
       FROM cv_import_items it
       JOIN campaigns c ON c.id = it.campaign_id
       WHERE c.organization_id = $1 AND ${CV_ATTENTION_SQL}
         AND ($2::uuid IS NULL OR c.id = $2::uuid)
       GROUP BY c.id
       ORDER BY count DESC, c.id
       LIMIT $3`,
      [organizationId, campaignId, limit],
    );
    return result.rows;
  }

  /** Published campaigns not yet expired at `now`. */
  async countOpenCampaigns(organizationId: string, now: Date): Promise<number> {
    const result = await this.query<{ n: number }>(
      `SELECT COUNT(*)::int AS n FROM campaigns c
       WHERE c.organization_id = $1 AND ${CAMPAIGN_OPEN_SQL}`,
      [organizationId, now],
    );
    return result.rows[0]?.n ?? 0;
  }

  /**
   * Per-campaign funnel and fit-band distribution: the open campaigns
   * (soonest expiry first) or, when `campaignId` is set, only that campaign
   * whatever its status.
   */
  async openCampaignProgress(
    organizationId: string,
    campaignId: string | null,
    now: Date,
    limit: number,
  ): Promise<CampaignProgressRow[]> {
    const band = (b: FitBandValue) =>
      `(COUNT(cc.id) FILTER (WHERE ${FIT_BAND_SQL} = '${b}'))::int AS fit_${b}`;
    const result = await this.query<ProgressSqlRow>(
      `SELECT c.id AS campaign_id, c.title, c.expires_at,
              COUNT(cc.id)::int AS candidates,
              (COUNT(cc.id) FILTER (WHERE ${STAGE_INVITED_SQL}))::int AS invited,
              (COUNT(cc.id) FILTER (WHERE ${STAGE_INTERVIEWED_SQL}))::int AS interviewed,
              (COUNT(cc.id) FILTER (WHERE ${STAGE_REPORTED_SQL}))::int AS reported,
              ${band('low')}, ${band('partial')}, ${band('good')}, ${band('strong')}
       FROM campaigns c
       LEFT JOIN campaign_candidates cc ON cc.campaign_id = c.id
       ${LATEST_INVITE_LATERAL}
       ${LATEST_COMPLETED_SESSION_LATERAL}
       WHERE c.organization_id = $1
         AND (CASE WHEN $3::uuid IS NULL THEN ${CAMPAIGN_OPEN_SQL} ELSE c.id = $3::uuid END)
       GROUP BY c.id
       ORDER BY c.expires_at ASC NULLS LAST, c.created_at DESC, c.id
       LIMIT $4`,
      [organizationId, now, campaignId, limit],
    );
    return result.rows.map(
      ({ fit_low, fit_partial, fit_good, fit_strong, ...row }) => ({
        ...row,
        fit: {
          low: fit_low,
          partial: fit_partial,
          good: fit_good,
          strong: fit_strong,
        },
      }),
    );
  }

  /** Completed sessions per local day (`tz`) between two `YYYY-MM-DD` dates. */
  async dailyCompleted(
    organizationId: string,
    campaignId: string | null,
    tz: string,
    fromDate: string,
    toDate: string,
  ): Promise<DailyCompletedRow[]> {
    const result = await this.query<DailyCompletedRow>(
      `SELECT to_char((s.completed_at AT TIME ZONE $2::text)::date, 'YYYY-MM-DD') AS date,
              COUNT(*)::int AS completed
       FROM interview_sessions s
       JOIN campaigns c ON c.id = s.campaign_id
       WHERE c.organization_id = $1
         AND s.status = 'completed' AND s.completed_at IS NOT NULL
         AND (s.completed_at AT TIME ZONE $2::text)::date
             BETWEEN $3::date AND $4::date
         AND ($5::uuid IS NULL OR s.campaign_id = $5::uuid)
       GROUP BY 1`,
      [organizationId, tz, fromDate, toDate, campaignId],
    );
    return result.rows;
  }
}
