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

export interface PdfExportResult {
  download_url?: string;
}
