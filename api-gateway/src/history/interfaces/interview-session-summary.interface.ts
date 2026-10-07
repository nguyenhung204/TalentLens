export interface InterviewSessionSummary {
  id: string;
  job_description_id: string;
  cv_document_id: string | null;
  status: string;
  started_at: Date | null;
  completed_at: Date | null;
  duration_seconds: number | null;
  overall_score: number | null;
  created_at: Date;
  title: string;
  company_name: string;
}
