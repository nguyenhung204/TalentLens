import { describe, expect, it, vi, afterEach } from 'vitest';
import {
  extractHrGroup,
  hrGroupTag,
  isHrGroup,
} from '@/lib/question-bank';
import { buildQuestionBankQuery } from '@/features/question-bank/api';
import type { QuestionBankListParams, QuestionBankListResponse } from '@/features/question-bank/types';

// Mock the API client
vi.mock('@/lib/api-client', () => ({
  apiJson: vi.fn(),
}));

import { apiJson } from '@/lib/api-client';

describe('question-bank taxonomy helpers', () => {
  it('builds hr-group tags', () => {
    expect(hrGroupTag('frontend')).toBe('hr-group:frontend');
  });

  it('extracts hr-group from tags', () => {
    expect(
      extractHrGroup(['react', 'hr-group:backend', 'source:luyenphongvan.online']),
    ).toBe('backend');
    expect(extractHrGroup(['react'])).toBeNull();
    expect(extractHrGroup(null)).toBeNull();
  });

  it('validates known hr groups', () => {
    expect(isHrGroup('frontend')).toBe(true);
    expect(isHrGroup('unknown')).toBe(false);
  });

  it('builds list query with filters and pagination', () => {
    const qs = buildQuestionBankQuery({
      scope: 'system',
      search: 'hooks',
      category: 'React',
      difficulty: 'beginner',
      hrGroup: 'frontend',
      page: 2,
      pageSize: 25,
    });
    const params = new URLSearchParams(qs);
    expect(params.get('scope')).toBe('system');
    expect(params.get('search')).toBe('hooks');
    expect(params.get('category')).toBe('React');
    expect(params.get('difficulty')).toBe('beginner');
    expect(params.get('hr_group')).toBe('frontend');
    expect(params.get('page')).toBe('2');
    expect(params.get('page_size')).toBe('25');
  });
});

describe('question-bank API integration', () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it('listQuestionBank sends scope parameter to backend', async () => {
    vi.mocked(apiJson).mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      pageSize: 20,
      totalPages: 0,
    });

    const { listQuestionBank } = await import('@/features/question-bank/api');
    await listQuestionBank({ scope: 'organization', hrGroup: 'frontend' });

    const firstCall = vi.mocked(apiJson).mock.calls[0];
    expect(firstCall[0]).toContain('scope=organization');
    expect(firstCall[0]).toContain('hr_group=frontend');
  });

  it('getQuestionBankFacets includes scope in query', async () => {
    vi.mocked(apiJson).mockResolvedValue({
      categories: [],
      difficulties: [],
      hr_groups: [],
    });

    const { getQuestionBankFacets } = await import('@/features/question-bank/api');
    await getQuestionBankFacets({ scope: 'organization', hrGroup: 'backend' });

    const firstCall = vi.mocked(apiJson).mock.calls[0];
    expect(firstCall[0]).toContain('scope=organization');
    expect(firstCall[0]).toContain('hr_group=backend');
  });
});
