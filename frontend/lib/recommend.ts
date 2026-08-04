export type InterviewFacet =
  | 'career'
  | 'behavior'
  | 'technical'
  | 'architecture'
  | 'security'
  | 'testing';

export interface RecommendedQuestion {
  id: string;
  question_text_en: string;
  question_text_vi: string | null;
  expected_answer_en: string | null;
  expected_answer_vi: string | null;
  tags: string[];
  category?: string | null;
  difficulty?: string | null;
  recommendation_score: number;
  interview_facet?: InterviewFacet;
  /** Internal debug only — do not drive FE business UI. */
  facet_confidence?: string;
}

export interface RecommendSection {
  facet: InterviewFacet;
  label: string;
  count: number;
  order: number;
  items: RecommendedQuestion[];
}

export interface CoverageBucket {
  matched: string[];
  missing: string[];
}

export interface RecommendCoverage {
  enabled: boolean;
  candidate: CoverageBucket;
  recommended: CoverageBucket;
}

export interface RecommendReason {
  jdGroups: string[];
  matchedCompetencies: string[];
  matchedKeywords: string[];
  inferredLevel: string | null;
  facetMix: Record<string, number>;
}

export interface RecommendMeta {
  limit: number;
  totalCandidates: number;
  totalRecommended: number;
  coveragePercent: number | null;
  generatedAt: string;
  algorithm: string;
}

export interface RecommendResponse {
  recommended: RecommendedQuestion[];
  sections: RecommendSection[];
  reason: RecommendReason;
  coverage: RecommendCoverage;
  meta: RecommendMeta;
}

export function parseRecommendResponse(payload: unknown): RecommendResponse {
  if (Array.isArray(payload)) {
    // Legacy: plain array of questions
    const recommended = payload as RecommendedQuestion[];
    return {
      recommended,
      sections: [],
      reason: {
        jdGroups: [],
        matchedCompetencies: [],
        matchedKeywords: [],
        inferredLevel: null,
        facetMix: {},
      },
      coverage: {
        enabled: false,
        candidate: { matched: [], missing: [] },
        recommended: { matched: [], missing: [] },
      },
      meta: {
        limit: recommended.length,
        totalCandidates: recommended.length,
        totalRecommended: recommended.length,
        coveragePercent: null,
        generatedAt: new Date().toISOString(),
        algorithm: 'legacy',
      },
    };
  }

  const body = (payload ?? {}) as Partial<RecommendResponse>;
  const recommended = Array.isArray(body.recommended) ? body.recommended : [];
  const sections = Array.isArray(body.sections)
    ? [...body.sections].sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
    : [];

  return {
    recommended,
    sections,
    reason: {
      jdGroups: body.reason?.jdGroups ?? [],
      matchedCompetencies: body.reason?.matchedCompetencies ?? [],
      matchedKeywords: body.reason?.matchedKeywords ?? [],
      inferredLevel: body.reason?.inferredLevel ?? null,
      facetMix: body.reason?.facetMix ?? {},
    },
    coverage: {
      enabled: Boolean(body.coverage?.enabled),
      candidate: {
        matched: body.coverage?.candidate?.matched ?? [],
        missing: body.coverage?.candidate?.missing ?? [],
      },
      recommended: {
        matched: body.coverage?.recommended?.matched ?? [],
        missing: body.coverage?.recommended?.missing ?? [],
      },
    },
    meta: {
      limit: body.meta?.limit ?? recommended.length,
      totalCandidates: body.meta?.totalCandidates ?? 0,
      totalRecommended:
        body.meta?.totalRecommended ?? recommended.length,
      coveragePercent:
        body.meta?.coveragePercent === undefined
          ? null
          : body.meta.coveragePercent,
      generatedAt: body.meta?.generatedAt ?? new Date().toISOString(),
      algorithm: body.meta?.algorithm ?? 'rule-based-v1',
    },
  };
}

export function facetI18nKey(facet: string): string {
  return `campaigns.recommend.facet.${facet}`;
}
