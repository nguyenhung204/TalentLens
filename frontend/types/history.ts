export interface InterviewSessionSummary {
  id: string;
  job_description_id: string;
  cv_document_id: string | null;
  status: string;
  started_at: string | null;
  completed_at: string | null;
  duration_seconds: number | null;
  overall_score: number | null;
  created_at: string;
}

export interface InterviewSessionDetail extends InterviewSessionSummary {
  user_id: string;
  summary: Record<string, unknown> | null;
  questions: InterviewQAEntry[];
}

export interface InterviewQAEntry {
  id: string;
  question_index: number;
  question_text: string;
  answer_text: string | null;
  score: number | null;
  feedback: Record<string, unknown> | null;
  created_at: string;
}

export interface PaginatedResponse<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}
