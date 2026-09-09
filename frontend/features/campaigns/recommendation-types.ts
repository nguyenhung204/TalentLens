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
