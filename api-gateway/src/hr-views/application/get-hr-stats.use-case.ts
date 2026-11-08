import { Injectable } from '@nestjs/common';
import {
  CampaignRepository,
  HrCandidateQueryRepository,
  HrMailQueryRepository,
  HrReportQueryRepository,
  HrStatsRepository,
} from '../../database';
import { assertOrgMember } from '../../campaigns/application/scoped-campaign';
import {
  DEFAULT_TIME_ZONE,
  isUnknownTimeZoneError,
  lastNDays,
  resolveTimeZone,
  TREND_DAYS,
  zeroFill,
} from '../domain/daily-series';
import { parseCandidateFilter, parseReportFilter } from '../domain/list-filter';
import type { HrStatsCommand, HrStatsResponse } from '../interfaces';

export const DASHBOARD_CAMPAIGN_LIMIT = 6;
export const CV_IMPORT_CAMPAIGN_LIMIT = 5;

/**
 * Dashboard numbers (GET /hr/stats). Funnel and to-do counts are computed by
 * the same repository methods and filters as the lists they link to, with one
 * clock for the whole request, so a card always equals its list total.
 */
@Injectable()
export class GetHrStatsUseCase {
  constructor(
    private readonly campaigns: CampaignRepository,
    private readonly candidates: HrCandidateQueryRepository,
    private readonly reports: HrReportQueryRepository,
    private readonly mail: HrMailQueryRepository,
    private readonly stats: HrStatsRepository,
  ) {}

  async execute(command: HrStatsCommand): Promise<HrStatsResponse> {
    const organizationId = command.organizationId;
    await assertOrgMember(this.campaigns, command.userId, organizationId);
    const now = new Date();
    const campaignId = command.campaignId ?? null;

    const [
      funnel,
      invitesExpiring,
      mailProblems,
      reportsUndecided,
      cvAttention,
      cvByCampaign,
      openCampaigns,
      campaigns,
      trend,
    ] = await Promise.all([
      this.candidates.countStages(organizationId, campaignId, now),
      this.candidates.count({
        organizationId,
        campaignId,
        now,
        ...parseCandidateFilter({ invite: 'expiring' }),
      }),
      this.mail.count({
        organizationId,
        campaignId,
        q: null,
        status: 'problem',
      }),
      this.reports.count({
        organizationId,
        campaignId,
        ...parseReportFilter({ decision: 'none' }),
      }),
      this.stats.cvImportAttention(organizationId, campaignId),
      this.stats.cvImportByCampaign(
        organizationId,
        campaignId,
        CV_IMPORT_CAMPAIGN_LIMIT,
      ),
      this.stats.countOpenCampaigns(organizationId, now),
      this.stats.openCampaignProgress(
        organizationId,
        campaignId,
        now,
        DASHBOARD_CAMPAIGN_LIMIT,
      ),
      this.trend(organizationId, campaignId, now, resolveTimeZone(command.tz)),
    ]);

    return {
      generated_at: now.toISOString(),
      timezone: trend.timezone,
      campaign_id: campaignId,
      funnel,
      todo: {
        invites_expiring_48h: invitesExpiring,
        mail_problems: mailProblems,
        reports_undecided: reportsUndecided,
        cv_import_attention: cvAttention,
        cv_import_by_campaign: cvByCampaign,
      },
      open_campaigns: openCampaigns,
      campaigns,
      trend: trend.days,
    };
  }

  /**
   * 14 zero-filled days in `tz`. A zone Intl knows but PostgreSQL's tzdata
   * does not falls back to the default zone instead of failing the request.
   */
  private async trend(
    organizationId: string,
    campaignId: string | null,
    now: Date,
    tz: string,
  ): Promise<{ timezone: string; days: HrStatsResponse['trend'] }> {
    try {
      return await this.trendIn(organizationId, campaignId, now, tz);
    } catch (error) {
      if (tz === DEFAULT_TIME_ZONE || !isUnknownTimeZoneError(error))
        throw error;
      return this.trendIn(organizationId, campaignId, now, DEFAULT_TIME_ZONE);
    }
  }

  private async trendIn(
    organizationId: string,
    campaignId: string | null,
    now: Date,
    timezone: string,
  ): Promise<{ timezone: string; days: HrStatsResponse['trend'] }> {
    const days = lastNDays(now, timezone, TREND_DAYS);
    const daily = await this.stats.dailyCompleted(
      organizationId,
      campaignId,
      timezone,
      days[0],
      days[days.length - 1],
    );
    return { timezone, days: zeroFill(daily, days) };
  }
}
