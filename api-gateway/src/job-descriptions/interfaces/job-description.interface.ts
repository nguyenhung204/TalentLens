export interface JobDescription {
  id: string;
  user_id: string;
  title: string;
  description_text: string;
  analysis_status: string;
  competencies: Record<string, unknown> | null;
  created_at: Date;
}
