export interface CreateSessionRequest {
  job_description_id: string;
  cv_document_id?: string;
  language_preference: 'en' | 'vi';
}

export interface CreateSessionResponse {
  id: string;
  user_id: string;
  job_description_id: string;
  cv_document_id: string | null;
  status: string;
  started_at: string | null;
  completed_at: string | null;
  duration_seconds: number | null;
  overall_score: number | null;
  summary: Record<string, unknown> | null;
  created_at: string;
}

export interface JobDescription {
  id: string;
  title: string;
  description_text: string;
  analysis_status: string;
  user_id: string;
  competencies: Record<string, unknown> | null;
  created_at: string;
}
