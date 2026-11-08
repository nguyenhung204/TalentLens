import type { FitLevel } from '@/lib/report-model/fit';

/** Shapes of the HR read model (`GET /hr/*`), mirroring api-gateway hr-views types. */

export interface HrPage<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export type FitFilter = FitLevel | 'none';
export type CandidateStage = 'all' | 'invited' | 'started' | 'interviewed' | 'reported';
export type InviteFilter =
  | 'none'
  | 'pending'
  | 'expiring'
  | 'in_progress'
  | 'completed'
  | 'expired'
  | 'revoked'
  | 'sendable';
export type MailedScope = 'all' | 'not_mailed' | 'mailed' | 'expiring';
export type CandidateSort = 'recent' | 'name' | 'fit' | 'expiry';
export type ReportSort = 'recent' | 'fit' | 'name';
export type IntegrityTag = 'GREEN' | 'YELLOW' | 'RED' | 'NONE';
export type DecisionFilter = 'none' | 'shortlist' | 'hold' | 'reject';
export type InviteState =
  | 'none'
  | 'pending'
  | 'in_progress'
  | 'completed'
  | 'expired'
  | 'revoked';

export interface HrCandidateRow {
  campaign_candidate_id: string;
  candidate_id: string;
  full_name: string;
  email: string;
  phone: string | null;
  campaign_id: string;
  campaign_title: string;
  campaign_status: string;
  campaign_expires_at: string | null;
  /** campaign_candidates status, lowercase. */
  status: string;
  cv_document_id: string | null;
  cv_filename: string | null;
  invite_id: string | null;
  invite_token: string | null;
  invite_status: string | null;
  invite_state: InviteState;
  invite_expires_at: string | null;
  last_mail_status: string | null;
  last_mail_at: string | null;
  session_id: string | null;
  session_status: string | null;
  completed_at: string | null;
  fit_band: FitLevel | null;
  report_ready: boolean;
  hr_decision: string | null;
  created_at: string;
}

export interface HrReportRow {
  session_id: string;
  candidate_id: string;
  full_name: string;
  email: string;
  campaign_id: string;
  campaign_title: string;
  campaign_status: string;
  completed_at: string | null;
  report_status: 'ready';
  pip_status: string | null;
  pip_error: string | null;
  integrity_tag: string | null;
  final_trust_score: number | string | null;
  fit_band: FitLevel | null;
  hr_decision: 'shortlist' | 'hold' | 'reject' | null;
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
  queued_at: string;
  processing_at: string | null;
  sent_at: string | null;
  delivered_at: string | null;
  failed_at: string | null;
  last_error: string | null;
  created_at: string;
  updated_at: string;
  candidate_name: string | null;
  campaign_title: string | null;
}

export interface CampaignGroup {
  campaign_id: string;
  title: string;
  status: string;
  expires_at: string | null;
  matching: number;
  total: number;
}

export type GroupScope = 'candidates' | 'reports';

/** Query values sent to the gateway; empty values are dropped before the request. */
export type HrQuery = Record<string, string | number | undefined>;

export interface HrStats {
  generated_at: string;
  timezone: string;
  campaign_id: string | null;
  funnel: { candidates: number; invited: number; started: number; interviewed: number; reported: number };
  todo: {
    invites_expiring_48h: number;
    mail_problems: number;
    reports_undecided: number;
    cv_import_attention: number;
    cv_import_by_campaign: Array<{ campaign_id: string; title: string; count: number }>;
  };
  open_campaigns: number;
  campaigns: Array<{
    campaign_id: string;
    title: string;
    expires_at: string | null;
    candidates: number;
    invited: number;
    interviewed: number;
    reported: number;
    fit: Record<FitLevel, number>;
  }>;
  trend: Array<{ date: string; completed: number }>;
}
