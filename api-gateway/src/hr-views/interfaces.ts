/** Commands of the HR read use-cases: raw query-string values, parsed by the domain. */

export interface HrListCommand {
  userId: string;
  organizationId: string;
  campaignId?: string;
  q?: string;
  page?: string;
  pageSize?: string;
}

export interface HrCandidateFilterInput {
  stage?: string;
  invite?: string;
  mailed?: string;
  fit?: string;
}

export interface HrReportFilterInput {
  integrityTag?: string;
  decision?: string;
  reeval?: string;
  fit?: string;
}

export interface HrCandidatesCommand
  extends HrListCommand, HrCandidateFilterInput {
  sort?: string;
}

export interface HrReportsCommand extends HrListCommand, HrReportFilterInput {
  sort?: string;
}

export interface HrMailCommand extends HrListCommand {
  status?: string;
}

export type CampaignGroupScope = 'candidates' | 'reports';

export interface HrCampaignGroupsCommand
  extends
    Omit<HrListCommand, 'campaignId'>,
    Omit<HrCandidateFilterInput, 'fit'>,
    Omit<HrReportFilterInput, 'fit'> {
  scope: CampaignGroupScope;
  fit?: string;
}

export interface HrStatsCommand {
  userId: string;
  organizationId: string;
  campaignId?: string;
  tz?: string;
}

export interface HrStatsResponse {
  generated_at: string;
  timezone: string;
  campaign_id: string | null;
  funnel: {
    candidates: number;
    invited: number;
    started: number;
    interviewed: number;
    reported: number;
  };
  todo: {
    invites_expiring_48h: number;
    mail_problems: number;
    reports_undecided: number;
    cv_import_attention: number;
    cv_import_by_campaign: Array<{
      campaign_id: string;
      title: string;
      count: number;
    }>;
  };
  open_campaigns: number;
  campaigns: Array<{
    campaign_id: string;
    title: string;
    expires_at: Date | null;
    candidates: number;
    invited: number;
    interviewed: number;
    reported: number;
    fit: { low: number; partial: number; good: number; strong: number };
  }>;
  trend: Array<{ date: string; completed: number }>;
}
