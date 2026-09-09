import { apiJson } from '@/lib/api-client';
import type {
  CreateQuestionBankItemInput,
  QuestionBankFacets,
  QuestionBankFacetsParams,
  QuestionBankItem,
  QuestionBankListParams,
  QuestionBankListResponse,
} from './types';

export function buildQuestionBankQuery(params: QuestionBankListParams): string {
  const query = new URLSearchParams();
  query.set('scope', params.scope ?? 'system');
  if (params.search?.trim()) query.set('search', params.search.trim());
  if (params.category) query.set('category', params.category);
  if (params.difficulty) query.set('difficulty', params.difficulty);
  if (params.hrGroup) query.set('hr_group', params.hrGroup);
  if (params.tag) query.set('tag', params.tag);
  if (params.organizationId) query.set('organization_id', params.organizationId);
  if (params.page) query.set('page', String(params.page));
  if (params.pageSize) query.set('page_size', String(params.pageSize));
  return query.toString();
}

/** Question-bank HTTP contract. UI components only consume typed results. */
export function listQuestionBank(
  params: QuestionBankListParams,
): Promise<QuestionBankListResponse> {
  return apiJson(
    `/question-bank?${buildQuestionBankQuery(params)}`,
    undefined,
    'Failed to load question bank',
  );
}

export function getQuestionBankFacets(
  params: QuestionBankFacetsParams = {},
): Promise<QuestionBankFacets> {
  const query = new URLSearchParams({ scope: params.scope ?? 'system' });
  if (params.hrGroup) query.set('hr_group', params.hrGroup);
  return apiJson(
    `/question-bank/facets?${query.toString()}`,
    undefined,
    'Failed to load question-bank filters',
  );
}

export function createQuestionBankItem(
  input: CreateQuestionBankItemInput,
): Promise<QuestionBankItem> {
  return apiJson(
    '/question-bank',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    },
    'Failed to create question',
  );
}
