export const HR_GROUPS = [
  'frontend',
  'backend',
  'mobile',
  'database',
  'messaging',
  'devops',
  'architecture',
  'ai-ml',
  'career',
] as const;

export type HrGroup = (typeof HR_GROUPS)[number];

export const DIFFICULTIES = ['beginner', 'intermediate', 'advanced'] as const;

export type QuestionDifficulty = (typeof DIFFICULTIES)[number];

export interface QuestionBankItem {
  id: string;
  question_text_en: string;
  question_text_vi: string | null;
  expected_answer_en: string | null;
  expected_answer_vi: string | null;
  tags: string[];
  category: string | null;
  difficulty: string | null;
  scope: string;
}

export interface QuestionBankListResponse {
  items: QuestionBankItem[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export interface QuestionBankFacets {
  categories: string[];
  difficulties: string[];
  hr_groups: string[];
}

export interface QuestionBankListParams {
  scope?: 'system' | 'organization';
  search?: string;
  category?: string;
  difficulty?: string;
  hrGroup?: string;
  tag?: string;
  organizationId?: string;
  page?: number;
  pageSize?: number;
}

export interface QuestionBankFacetsParams {
  scope?: 'system' | 'organization';
  hrGroup?: string;
}

export interface CreateQuestionBankItemInput {
  scope: 'system' | 'organization';
  question_text_en: string;
  question_text_vi?: string;
  expected_answer_en?: string;
  expected_answer_vi?: string;
  tags: string[];
  category?: string;
  difficulty?: string;
}
