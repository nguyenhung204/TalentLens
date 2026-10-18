import type { CampaignCandidate as CandidateRecord } from '@/features/candidates/types';

/**
 * Contracts for the HR candidate report.
 *
 * These mirror what the API actually returns today — `GET /campaigns/:id/candidates`,
 * `GET /history/:sessionId`, `GET /media/sessions/:sessionId`,
 * `GET /consents/sessions/:sessionId` and `GET /reports/:sessionId/audit`.
 * Keep them snake_case so there is no silent drift between DB, gateway and UI.
 */

/** Candidate fields rendered by the interview report. */
export type CampaignCandidate = Pick<
  CandidateRecord,
  | 'candidate_id'
  | 'full_name'
  | 'email'
  | 'status'
  | 'cv_document_id'
  | 'cv_filename'
  | 'session_id'
>;

/** `question_index` 0 is the greeting turn; real questions are 1-based. */
export interface QAEntry {
  id: string;
  question_index: number;
  question_text: string;
  answer_text: string | null;
  score: number | null;
  feedback: Record<string, unknown> | null;
  answer_summary?: string | null;
  semantic_match?: Record<string, unknown> | null;
  expected_answer_fit?: string | null;
  question_source?: string | null;
  expected_concepts?: string[] | null;
}

export interface SessionDetail {
  id: string;
  status: string;
  overall_score: number | null;
  summary: Record<string, unknown> | null;
  created_at: string | null;
  started_at: string | null;
  completed_at: string | null;
  paused_at?: string | null;
  duration_seconds?: number | null;
  language_preference?: string | null;
  attempt_count?: number | null;
  max_attempts?: number | null;
  last_interrupt_reason?: string | null;
  coverage_json?: CoverageMatrix | CoverageItem[] | { items?: CoverageItem[] } | null;
  questions: QAEntry[];
}

export type CoverageStatus = 'covered' | 'vague' | 'missing';

export interface CoverageItem {
  concept: string;
  status: CoverageStatus | string;
  quote?: string | null;
  source_question_index?: number;
  assigned_question_index?: number;
  start_ms?: number | null;
  end_ms?: number | null;
}

export interface CoverageMatrix {
  overall_score?: number;
  items: CoverageItem[];
}

export interface ObservableSignal {
  id: string;
  question_index: number;
  signal_type: string;
  value_json: Record<string, unknown>;
}

export interface InterruptEvent {
  id: string;
  attempt_number: number;
  question_index: number;
  reasons: string[];
  client_metadata?: Record<string, unknown> | null;
  created_at: string;
}

export interface TechnicalEvent {
  id: string;
  question_index: number;
  event_type: string;
  value_json: Record<string, unknown>;
  created_at: string;
}

export interface TechnicalReport {
  face_present_ratio: number | string | null;
  camera_coverage_ratio: number | string | null;
  tab_switch_count: number;
  fullscreen_exit_count: number;
  screen_share_stop_count: number;
  observations: unknown[];
  disclaimer: string;
}

export interface IntegrityReport {
  final_trust_score: number | string | null;
  integrity_tag: string;
  vision_telemetry: Record<string, unknown> | null;
  voice_biometrics: Record<string, unknown> | null;
  behavioral_cadence: Record<string, unknown> | null;
  action_taken: string | null;
  scorecard: Record<string, unknown> | null;
  security_alerts?: string[] | null;
}

export interface Chapter {
  question_index: number;
  sentence_index: number;
  start_ms: number;
  end_ms: number;
  sentence_text: string;
  /** Set by the rich-media worker (round 4); inferred when absent. */
  speaker?: 'ai' | 'candidate' | null;
}

export interface SessionConsent {
  mic: boolean;
  camera: boolean;
  screen: boolean;
  llm_processing: boolean;
  retention_days: number;
  accepted_at: string;
}

export interface AuditEntry {
  actor: string;
  action: string;
  entity_type: string;
  created_at: string;
  payload?: Record<string, unknown> | null;
}

export type ReportTabId =
  | 'overview'
  | 'transcript'
  | 'proctor'
  | 'cvfit'
  | 'session';

/** Semantic tone shared by scores, badges and bars across the report. */
export type ReportTone = 'poor' | 'fair' | 'good' | 'neutral';

/**
 * Rolled-up proctoring state. `processing` means the audit workers have not
 * written their reports yet — it is not the same as "clean".
 */
export type SystemStatusKind = 'clear' | 'processing' | 'attention';
