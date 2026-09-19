import type { CvStructuredPreview } from '@/types/cv';

export type CampaignLanguage = 'en' | 'vi';
export type CampaignQuestionSource = 'hr' | 'system' | 'cv_verify';

export interface PaginatedResponse<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

/** List projection used by the campaigns and candidates views. */
export interface CampaignSummary {
  id: string;
  title: string;
  status: string;
  expires_at: string | null;
  language_preference: string;
}

/** Detail projection used by the campaign workspace. */
export interface CampaignDetail extends CampaignSummary {
  screen_record_optional: boolean;
}

/** API response. Older rows may omit fields that are required when saving. */
export interface CampaignQuestionResponse {
  id?: string;
  question_bank_item_id?: string | null;
  question_text: string;
  expected_answer?: string | null;
  language?: CampaignLanguage | string;
  source?: CampaignQuestionSource | string;
  sort_order?: number;
}

/** Validated payload accepted when replacing a campaign's question set. */
export interface CampaignQuestionInput {
  question_bank_item_id?: string;
  question_text: string;
  expected_answer: string;
  language: CampaignLanguage;
  source: CampaignQuestionSource;
  sort_order: number;
}

/** Editable question state; preserves the null sent by legacy read endpoints. */
export type CampaignQuestionDraft = Omit<
  CampaignQuestionInput,
  'question_bank_item_id'
> & {
  id?: string;
  question_bank_item_id?: string | null;
};

export interface CampaignImportItem {
  id: string;
  original_filename: string | null;
  status: string;
  extracted_email: string | null;
  extracted_full_name: string | null;
  extracted_phone: string | null;
  extracted_skills: string[];
  structured_preview: CvStructuredPreview | null;
  cv_document_id?: string | null;
}

export interface CampaignImportBatch {
  id: string;
}

export interface CampaignImportUploadTarget {
  upload_url: string;
  file_id: string;
  import_item_id: string;
}

export interface CreateCampaignInput {
  organization_id: string;
  title: string;
  jd_text: string;
  language_preference: CampaignLanguage;
  expires_at?: string;
  screen_record_optional: boolean;
}

export interface CreateCampaignResult {
  id: string;
}

export interface JobDescription {
  id: string;
  user_id: string;
  title: string;
  description_text: string;
  analysis_status: string;
  competencies: Record<string, unknown> | null;
  created_at: string;
}

export interface UpdateJobDescriptionInput {
  title?: string;
  description_text?: string;
}

export interface UpdateCampaignImportItemInput {
  email: string;
  full_name: string;
  phone?: string;
}
