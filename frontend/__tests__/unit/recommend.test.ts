import { describe, expect, it } from 'vitest';
import {
  facetI18nKey,
  parseRecommendResponse,
} from '@/lib/recommend';

describe('parseRecommendResponse', () => {
  it('parses v1 payload and sorts sections by order', () => {
    const parsed = parseRecommendResponse({
      recommended: [{ id: '1', question_text_en: 'Q', recommendation_score: 1 }],
      sections: [
        { facet: 'technical', label: 't', count: 1, order: 3, items: [] },
        { facet: 'career', label: 'c', count: 1, order: 1, items: [] },
      ],
      reason: {
        jdGroups: ['frontend'],
        matchedCompetencies: ['React'],
        matchedKeywords: ['React'],
        inferredLevel: 'beginner',
        facetMix: { career: 4 },
      },
      coverage: {
        enabled: true,
        candidate: { matched: ['React'], missing: ['AWS'] },
        recommended: { matched: ['React'], missing: ['AWS'] },
      },
      meta: {
        limit: 20,
        totalCandidates: 100,
        totalRecommended: 1,
        coveragePercent: 50,
        generatedAt: '2026-01-01T00:00:00.000Z',
        algorithm: 'rule-based-v1',
      },
    });

    expect(parsed.sections.map((s) => s.facet)).toEqual([
      'career',
      'technical',
    ]);
    expect(parsed.coverage.enabled).toBe(true);
    expect(parsed.meta.coveragePercent).toBe(50);
    expect(facetI18nKey('behavior')).toBe('campaigns.recommend.facet.behavior');
  });

  it('treats legacy array as recommended without coverage', () => {
    const parsed = parseRecommendResponse([
      { id: 'a', question_text_en: 'Old', recommendation_score: 1 },
    ]);
    expect(parsed.recommended).toHaveLength(1);
    expect(parsed.coverage.enabled).toBe(false);
    expect(parsed.meta.coveragePercent).toBeNull();
  });
});
