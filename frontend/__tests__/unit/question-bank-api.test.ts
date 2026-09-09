import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createQuestionBankItem,
  getQuestionBankFacets,
  listQuestionBank,
} from '@/features/question-bank/api';

describe('question-bank API contract', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('serializes filters once at the feature boundary', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({ items: [], total: 0, page: 2, pageSize: 25, totalPages: 0 }),
        { status: 200 },
      ),
    );

    await listQuestionBank({
      scope: 'system',
      search: '  react hooks  ',
      hrGroup: 'frontend',
      page: 2,
      pageSize: 25,
    });

    expect(fetchMock).toHaveBeenCalledWith(
      'http://localhost:3001/question-bank?scope=system&search=react+hooks&hr_group=frontend&page=2&page_size=25',
      { credentials: 'include' },
    );
  });

  it('uses typed API calls for facets and question creation', async () => {
    fetchMock
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ categories: ['frontend'], difficulties: [], hr_groups: ['frontend'] }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ id: 'question-1' }), { status: 201 }),
      );

    await expect(
      getQuestionBankFacets({ scope: 'system', hrGroup: 'frontend' }),
    ).resolves.toMatchObject({ categories: ['frontend'] });

    await expect(
      createQuestionBankItem({
        scope: 'system',
        question_text_en: 'Explain dependency inversion.',
        tags: ['architecture'],
      }),
    ).resolves.toMatchObject({ id: 'question-1' });

    expect(fetchMock.mock.calls[0][0]).toBe(
      'http://localhost:3001/question-bank/facets?scope=system&hr_group=frontend',
    );
    expect(fetchMock.mock.calls[1]).toMatchObject([
      'http://localhost:3001/question-bank',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
      },
    ]);
  });
});
