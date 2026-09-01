import { extractJobProfile } from './extract-job-profile';
import { mapHrGroups, buildPrefilterTags } from './map-hr-groups';
import { scoreQuestions } from './score';
import { diversifyQuestions } from './diversify';
import {
  buildRecommendResponse,
  emptyRecommendResponse,
} from './build-response';
import type { QuestionBankRow, RecommendResponse } from './types';

export { flattenCompetencies } from './flatten-competencies';
export { extractJobProfile } from './extract-job-profile';
export {
  mapHrGroups,
  buildPrefilterTags,
  buildPrimaryPrefilterTags,
  hrGroupTag,
} from './map-hr-groups';
export { assignFacet } from './facet';
export { FACET_MIX, SECTION_DISPLAY_ORDER, resolveFacetMix } from './facet-mix';
export { scoreQuestions } from './score';
export { diversifyQuestions } from './diversify';
export {
  buildDualCoverage,
  buildCoverageBucket,
  coveragePercent,
} from './coverage';
export {
  buildRecommendResponse,
  emptyRecommendResponse,
} from './build-response';
export type {
  InterviewFacet,
  FacetConfidence,
  DifficultyLevel,
  QuestionBankRow,
  JobProfile,
  ScoredQuestion,
  CoverageBucket,
  RecommendCoverage,
  RecommendSection,
  RecommendReason,
  RecommendMeta,
  RecommendResponse,
  FacetAssignment,
  FacetMixConfig,
} from './types';

export const DEFAULT_PREFILTER_LIMIT = Number(
  process.env.JD_PREFILTER_LIMIT ?? 300,
);

/**
 * Pure pipeline over an already-prefiltered candidate pool.
 */
export function runRecommendPipeline(input: {
  title?: string | null;
  descriptionText?: string | null;
  competencies?: unknown;
  candidates: QuestionBankRow[];
  limit?: number;
}): RecommendResponse {
  const limit = Math.max(1, Math.min(100, input.limit ?? 20));
  const profile = extractJobProfile({
    title: input.title,
    descriptionText: input.descriptionText,
    competencies: input.competencies,
  });
  const jdGroups = mapHrGroups({
    title: profile.title,
    competencies: profile.competencies,
    descriptionText: profile.descriptionText,
  });

  if (!input.candidates.length) {
    return emptyRecommendResponse(limit, profile.inferredLevel);
  }

  const scored = scoreQuestions(input.candidates, profile, jdGroups);
  const { selected, facetMix } = diversifyQuestions(
    scored,
    limit,
    profile.inferredLevel,
    profile.title,
  );

  return buildRecommendResponse({
    selected,
    candidatePool: input.candidates,
    profile,
    jdGroups,
    facetMix,
    limit,
  });
}
