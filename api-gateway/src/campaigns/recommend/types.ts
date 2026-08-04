export type InterviewFacet =
  | 'career'
  | 'behavior'
  | 'technical'
  | 'architecture'
  | 'security'
  | 'testing';

export type FacetConfidence =
  | 'tag'
  | 'hr-group'
  | 'category'
  | 'keyword'
  | 'default';

export type DifficultyLevel = 'beginner' | 'intermediate' | 'advanced';

export interface QuestionBankRow {
  id: string;
  question_text_en: string;
  question_text_vi: string | null;
  expected_answer_en: string | null;
  expected_answer_vi: string | null;
  tags: string[] | null;
  category: string | null;
  difficulty: string | null;
  scope?: string;
  created_at?: string | Date;
  [key: string]: unknown;
}

export interface JobProfile {
  title: string;
  descriptionText: string;
  competencies: string[];
  keywords: string[];
  inferredLevel: DifficultyLevel | null;
}

export interface ScoredQuestion extends QuestionBankRow {
  recommendation_score: number;
  interview_facet: InterviewFacet;
  facet_confidence: FacetConfidence;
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

export interface RecommendSection {
  facet: InterviewFacet;
  label: string;
  count: number;
  order: number;
  items: ScoredQuestion[];
}

export interface RecommendReason {
  jdGroups: string[];
  matchedCompetencies: string[];
  matchedKeywords: string[];
  inferredLevel: DifficultyLevel | null;
  facetMix: Record<string, number>;
}

export interface RecommendMeta {
  limit: number;
  totalCandidates: number;
  totalRecommended: number;
  coveragePercent: number | null;
  generatedAt: string;
  algorithm: 'rule-based-v1';
}

export interface RecommendResponse {
  recommended: ScoredQuestion[];
  sections: RecommendSection[];
  reason: RecommendReason;
  coverage: RecommendCoverage;
  meta: RecommendMeta;
}

export interface FacetAssignment {
  facet: InterviewFacet;
  confidence: FacetConfidence;
}

export interface FacetMixConfig {
  required: Partial<Record<InterviewFacet, number>>;
  optional: Partial<Record<InterviewFacet, number>>;
}
