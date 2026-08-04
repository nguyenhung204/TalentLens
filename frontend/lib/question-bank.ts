/** HR taxonomy for system question bank (`hr-group:*` tags). */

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

export const HR_GROUP_TAG_PREFIX = 'hr-group:';

export function hrGroupTag(group: string): string {
  return `${HR_GROUP_TAG_PREFIX}${group}`;
}

export function extractHrGroup(tags: string[] | null | undefined): string | null {
  if (!tags?.length) return null;
  for (const tag of tags) {
    if (tag.startsWith(HR_GROUP_TAG_PREFIX)) {
      return tag.slice(HR_GROUP_TAG_PREFIX.length) || null;
    }
  }
  return null;
}

export function isHrGroup(value: string): value is HrGroup {
  return (HR_GROUPS as readonly string[]).includes(value);
}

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

export function buildQuestionBankQuery(params: QuestionBankListParams): string {
  const qs = new URLSearchParams();
  qs.set('scope', params.scope ?? 'system');
  if (params.search?.trim()) qs.set('search', params.search.trim());
  if (params.category) qs.set('category', params.category);
  if (params.difficulty) qs.set('difficulty', params.difficulty);
  if (params.hrGroup) qs.set('hr_group', params.hrGroup);
  if (params.tag) qs.set('tag', params.tag);
  if (params.organizationId) qs.set('organization_id', params.organizationId);
  if (params.page) qs.set('page', String(params.page));
  if (params.pageSize) qs.set('page_size', String(params.pageSize));
  return qs.toString();
}
