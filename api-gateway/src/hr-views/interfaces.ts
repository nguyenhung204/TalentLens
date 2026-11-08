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
