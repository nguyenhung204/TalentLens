import type { CampaignCandidate } from '@/features/candidates/types';
import type { CampaignSummary } from '@/features/campaigns/types';
import type { CvAnalysisResult } from '@/types/cv-analysis';
import type { JdMatchResult } from '@/types/jd-match';
import type {
  AuditEntry,
  IntegrityReport,
  InterruptEvent,
  SessionConsent,
  SessionDetail,
  TechnicalEvent,
  TechnicalReport,
} from '@/types/report';

/** Media and proctoring payload returned for an interview session. */
export interface ReportMediaBundle {
  chapters?: unknown;
  interrupt_events?: InterruptEvent[];
  technical_events?: TechnicalEvent[];
  technical_report?: TechnicalReport | null;
  integrity_report?: IntegrityReport | null;
  pip_playback_url?: string | null;
  pip_media?: {
    status?: 'pending' | 'ready' | 'failed' | string;
    error_message?: string | null;
  } | null;
  /** rich_media_jobs.status; 'failed' means no recording will be produced. */
  rich_media_status?: string | null;
  /** Why the recording is unavailable (PiP row first, then job error). */
  pip_error?: string | null;
  /** P4 (round 4). Absent for older sessions; normalised by report-insights. */
  proctoringEvents?: unknown;
  proctoring_events?: unknown;
  captureFlags?: string[];
  capture_flags?: string[];
  recordingStartedAt?: string | null;
  recording_started_at?: string | null;
}

/** One HR report queue entry, keyed by the completed interview session. */
export interface ReportListItem {
  session_id: string;
  candidate_id: string;
  full_name: string;
  email: string;
  campaign_id: string;
  campaign_title: string;
  completed_at: string | null;
  report_status: 'ready' | 'processing' | 'attention';
  pip_status: string | null;
  pip_error: string | null;
  /** GREEN | YELLOW | RED; null until the integrity worker has run. */
  integrity_tag?: string | null;
  final_trust_score?: number | string | null;
  /**
   * How well the interview fits this role (0-10). Shown to HR as a fit band,
   * never as a number: it is not a measure of the candidate's ability.
   */
  overall_score?: number | string | null;
  hr_decision?: HrDecisionValue | null;
  needs_re_evaluation?: boolean;
}

export type HrDecisionValue = 'shortlist' | 'hold' | 'reject';

export interface HrDecisionView {
  id: string;
  decision: HrDecisionValue;
  note: string | null;
  decided_by: string | null;
  decided_at: string;
}

export interface HrDecisionState {
  current: HrDecisionView | null;
  /** Newest first, including the current one. */
  history: HrDecisionView[];
}

/** A non-critical report resource: unavailable data should not hide the report. */
export interface OptionalReportResource<T> {
  data: T | null;
  unavailable: boolean;
}

export interface CandidateReviewResources {
  candidate: CampaignCandidate | null;
  campaign: CampaignSummary | null;
  session: SessionDetail | null;
  media: ReportMediaBundle | null;
  consent: OptionalReportResource<SessionConsent>;
  audit: OptionalReportResource<{ entries: AuditEntry[] }>;
  cvAnalysis: CvAnalysisResult | null;
  jdMatch: JdMatchResult | null;
}

