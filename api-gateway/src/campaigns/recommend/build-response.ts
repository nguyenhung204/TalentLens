import { FACET_LABEL_KEYS, SECTION_DISPLAY_ORDER } from './facet-mix';
import { INTERVIEW_FACETS } from './facet';
import { coveragePercent, buildDualCoverage } from './coverage';
import type {
  DifficultyLevel,
  JobProfile,
  QuestionBankRow,
  RecommendResponse,
  ScoredQuestion,
} from './types';

export function buildRecommendResponse(input: {
  selected: ScoredQuestion[];
  candidatePool: QuestionBankRow[];
  profile: JobProfile;
  jdGroups: string[];
  facetMix: Record<string, number>;
  limit: number;
}): RecommendResponse {
  const {
    selected,
    candidatePool,
    profile,
    jdGroups,
    facetMix,
    limit,
  } = input;

  const coverage = buildDualCoverage(
    profile.competencies,
    candidatePool,
    selected,
  );

  const sections = INTERVIEW_FACETS.map((facet) => {
    const items = selected.filter((q) => q.interview_facet === facet);
    return {
      facet,
      label: FACET_LABEL_KEYS[facet],
      count: items.length,
      order: SECTION_DISPLAY_ORDER[facet],
      items,
    };
  })
    .filter((s) => s.count > 0)
    .sort((a, b) => a.order - b.order);

  const matchedCompetencies = coverage.enabled
    ? coverage.recommended.matched
    : [];

  const matchedKeywords = profile.keywords.filter((k) => {
    const needle = k.toLowerCase();
    return selected.some((q) => {
      const blob = [
        q.question_text_en,
        q.question_text_vi,
        ...(q.tags ?? []),
        q.category,
      ]
        .join(' ')
        .toLowerCase();
      return blob.includes(needle);
    });
  });

  return {
    recommended: selected,
    sections,
    reason: {
      jdGroups,
      matchedCompetencies,
      matchedKeywords: matchedKeywords.slice(0, 12),
      inferredLevel: profile.inferredLevel,
      facetMix,
    },
    coverage,
    meta: {
      limit,
      totalCandidates: candidatePool.length,
      totalRecommended: selected.length,
      coveragePercent: coveragePercent(coverage, profile.competencies.length),
      generatedAt: new Date().toISOString(),
      algorithm: 'rule-based-v1',
    },
  };
}

export function emptyRecommendResponse(
  limit: number,
  level: DifficultyLevel | null = null,
): RecommendResponse {
  return buildRecommendResponse({
    selected: [],
    candidatePool: [],
    profile: {
      title: '',
      descriptionText: '',
      competencies: [],
      keywords: [],
      inferredLevel: level,
    },
    jdGroups: [],
    facetMix: {},
    limit,
  });
}
