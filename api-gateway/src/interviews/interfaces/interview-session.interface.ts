export interface InterviewSession {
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
  }>;
}
