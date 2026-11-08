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
    const timezone = resolveTimeZone(command.tz);
    const days = lastNDays(now, timezone, TREND_DAYS);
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
      daily,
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
      this.stats.dailyCompleted(
        organizationId,
        campaignId,
        timezone,
        days[0],
        days[days.length - 1],
      ),
    ]);

    return {
      generated_at: now.toISOString(),
      timezone,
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
      trend: zeroFill(daily, days),
    };
  }
}
