export interface InterviewQAEntry {
  id: string;
  question_index: number;
  question_text: string;
  answer_text: string | null;
  answer_audio_path: string | null;
  score: number | null;
  feedback: Record<string, unknown> | null;
  answer_summary: string | null;
  expected_answer_fit: string | null;
  semantic_match: Record<string, unknown> | null;
  question_source: string | null;
  expected_concepts?: unknown;
  created_at: Date;
}

export interface InterviewSessionDetail {
  id: string;
  user_id: string;
  job_description_id: string;
  cv_document_id: string | null;
  status: string;
  started_at: Date | null;
  completed_at: Date | null;
  duration_seconds: number | null;
  overall_score: number | null;
  summary: Record<string, unknown> | null;
  created_at: Date;
  /** Interview language — the HR report renders scores/labels against it. */
  language_preference: string | null;
  /** Attempt + pause tracking surfaced in the HR report session log. */
  attempt_count: number | null;
  max_attempts: number | null;
  paused_at: Date | null;
  last_interrupt_reason: string | null;
  coverage_json?: unknown;
  questions: InterviewQAEntry[];
}
