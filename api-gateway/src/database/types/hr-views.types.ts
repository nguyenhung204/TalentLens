/**
 * Filter and row shapes of the HR read model (`/hr/*`). The hr-views domain
 * declares the same string unions; TypeScript checks they stay compatible
 * where the use-cases hand filters to the repositories.
 */

export type FitBandValue = 'low' | 'partial' | 'good' | 'strong';
export type FitFilterValue = FitBandValue | 'none';
export type CandidateStageFilter =
  | 'all'
  | 'invited'
  | 'started'
  | 'interviewed'
  | 'reported';
export type InviteStateFilter =
  | 'none'
  | 'pending'
  | 'expiring'
  | 'in_progress'
  | 'completed'
  | 'expired'
  | 'revoked'
  | 'sendable';
export type MailedScopeFilter = 'all' | 'not_mailed' | 'mailed' | 'expiring';
export type CandidateSortKey = 'recent' | 'name' | 'fit' | 'expiry';
export type ReportSortKey = 'recent' | 'fit' | 'name';
export type IntegrityTagFilter = 'GREEN' | 'YELLOW' | 'RED' | 'NONE';
export type DecisionFilter = 'none' | 'shortlist' | 'hold' | 'reject';

export interface HrPageBounds {
  limit: number;
  offset: number;
}

export interface HrCandidateFilter {
  organizationId: string;
  campaignId: string | null;
  q: string | null;
  stage: CandidateStageFilter;
  invite: InviteStateFilter | null;
  /** Only applied together with `invite = 'sendable'`. */
  mailed: MailedScopeFilter;
  fit: FitFilterValue[];
  sort: CandidateSortKey;
  /** Single clock for every time predicate of the request (`$2` in SQL). */
  now: Date;
}

export interface HrReportFilter {
  organizationId: string;
  campaignId: string | null;
  q: string | null;
  integrityTag: IntegrityTagFilter | null;
  decision: DecisionFilter | null;
  reeval: boolean;
  fit: FitFilterValue[];
  sort: ReportSortKey;
}

export interface HrMailFilter {
  organizationId: string;
  campaignId: string | null;
  q: string | null;
  /** A MAIL_STATUS value or `problem` (failed and not re-sent since). */
  status: string | null;
}

export interface HrCandidateRow {
  campaign_candidate_id: string;
  candidate_id: string;
  full_name: string;
  email: string;
  phone: string | null;
  campaign_id: string;
  campaign_title: string;
  campaign_status: string;
  campaign_expires_at: Date | null;
  status: string;
  cv_document_id: string | null;
  cv_filename: string | null;
  invite_id: string | null;
  invite_token: string | null;
  invite_status: string | null;
  invite_state: string;
  invite_expires_at: Date | null;
  last_mail_status: string | null;
  last_mail_at: Date | null;
  session_id: string | null;
  session_status: string | null;
  completed_at: Date | null;
  fit_band: FitBandValue | null;
  report_ready: boolean;
  hr_decision: string | null;
  created_at: Date;
}

export interface HrReportRow {
  session_id: string;
  candidate_id: string;
  full_name: string;
  email: string;
  campaign_id: string;
  campaign_title: string;
  campaign_status: string;
  completed_at: Date | null;
  report_status: 'ready';
  pip_status: string | null;
  pip_error: string | null;
  integrity_tag: string | null;
  final_trust_score: number | null;
  fit_band: FitBandValue | null;
  hr_decision: string | null;
  needs_re_evaluation: boolean;
}

export interface HrMailRow {
  id: string;
  organization_id: string;
  invite_id: string | null;
  campaign_id: string | null;
  candidate_id: string | null;
  recipient: string;
  sender: string;
  reply_to: string | null;
  subject: string;
  provider: string;
  provider_message_id: string | null;
  status: string;
  attempts: number;
  queued_at: Date;
  processing_at: Date | null;
  sent_at: Date | null;
  delivered_at: Date | null;
  failed_at: Date | null;
  last_error: string | null;
  created_at: Date;
  updated_at: Date;
  candidate_name: string | null;
  campaign_title: string | null;
}

export interface CampaignGroupRow {
  campaign_id: string;
  title: string;
  status: string;
  expires_at: Date | null;
  matching: number;
  total: number;
}

export interface HrPageResult<T> {
  items: T[];
  total: number;
}

export interface HrStageCounts {
  candidates: number;
  invited: number;
  started: number;
  interviewed: number;
  reported: number;
}

export interface CvImportCampaignCount {
  campaign_id: string;
  title: string;
  count: number;
}

export interface CampaignProgressRow {
  campaign_id: string;
  title: string;
  expires_at: Date | null;
  candidates: number;
  invited: number;
  interviewed: number;
  reported: number;
  fit: Record<FitBandValue, number>;
}

export interface DailyCompletedRow {
  date: string;
  completed: number;
}

export type BulkAudienceScopeValue =
  | 'not_mailed'
  | 'mailed'
  | 'expiring'
  | 'all';

export interface BulkAudienceFilter {
  organizationId: string;
  campaignId: string;
  mailed: BulkAudienceScopeValue;
  q: string | null;
  now: Date;
}

export interface BulkAudienceCounts {
  eligible: number;
  no_invite: number;
  not_pending: number;
  expired: number;
  revoked: number;
  /** Sendable invites that already got the mail (any scope). */
  mailed: number;
  missing_email: number;
  campaign_closed: number;
}

export interface BulkAudienceSampleRow {
  candidate_id: string;
  full_name: string;
  email: string;
  invite_id: string;
}

export interface CampaignInOrgRow {
  id: string;
  status: string;
  expires_at: Date | null;
}
