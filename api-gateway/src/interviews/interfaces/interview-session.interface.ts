export interface InterviewSession {
  id: string;
  user_id: string;
  job_description_id: string;
  cv_document_id: string | null;
  language_preference?: string;
  status: string;
  started_at: Date | null;
  completed_at: Date | null;
  duration_seconds: number | null;
  overall_score: number | null;
  summary: Record<string, unknown> | null;
  created_at: Date;
  attempt_count?: number;
  max_attempts?: number;
  current_question_index?: number;
  media_manifest_revision?: number;
  paused_at?: Date | null;
  last_interrupt_reason?: string | null;
  campaign_id?: string | null;
  candidate_id?: string | null;
}

export interface SessionCheckpoint {
  session: InterviewSession;
  completed_qa: InterviewQA[];
  current_question_index: number;
  /** Prescribed questions for this interview (<= 15); null when unknown. */
  total_questions: number | null;
  attempts_remaining: number;
  interrupt_events: Array<{
    id: string;
    attempt_number: number;
    question_index: number;
    reasons: string[];
    created_at: Date;
  }>;
  consent?: {
    has_consent: boolean;
    accepted_at: Date | null;
  } | null;
}

export interface InterruptResult {
  session_id: string;
  status: string;
  attempt_count: number;
  max_attempts: number;
  attempts_remaining: number;
  current_question_index: number;
  forfeited: boolean;
}

export interface InterviewQA {
  id: string;
  session_id: string;
  question_index: number;
  question_text: string;
  answer_text: string | null;
  answer_audio_path: string | null;
  score: number | null;
  feedback: Record<string, unknown> | null;
  created_at: Date;
}

/** Durable recovery view for a client-owned answer submission. */
export interface AnswerSubmissionRecovery {
  submission_id: string;
  question_id: string;
  turn_id: string;
  question_index: number;
  qa_id: string | null;
  status:
    | 'pending'
    | 'delivering'
    | 'retry_wait'
    | 'signaled'
    | 'processed'
    | 'rejected';
  workflow_status: 'accepted' | 'duplicate' | 'STALE_TURN' | 'failed' | null;
  applied_action: string | null;
  error_message: string | null;
  updated_at: Date;
}

export interface SessionCompletedEvent {
  sessionId: string;
  summary: Record<string, unknown>;
  overall_score: number;
  duration_seconds: number;
  scores: Array<{
    question_index: number;
    question_text: string;
    answer_text: string;
    score: number;
    feedback: Record<string, unknown>;
    expected_concepts?: string[];
  }>;
}
