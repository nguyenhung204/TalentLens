import type { DifficultyLevel, FacetMixConfig, InterviewFacet } from './types';
import { INTERVIEW_FACETS } from './facet';

/** Display order for sections — FE sorts by `order` only. */
export const SECTION_DISPLAY_ORDER: Record<InterviewFacet, number> = {
  career: 1,
  behavior: 2,
  technical: 3,
  architecture: 4,
  security: 5,
  testing: 6,
};

export const FACET_LABEL_KEYS: Record<InterviewFacet, string> = {
  career: 'campaigns.recommend.facet.career',
  behavior: 'campaigns.recommend.facet.behavior',
  technical: 'campaigns.recommend.facet.technical',
  architecture: 'campaigns.recommend.facet.architecture',
  security: 'campaigns.recommend.facet.security',
  testing: 'campaigns.recommend.facet.testing',
};

/**
 * Target counts for limit=20. Scaled proportionally for other limits.
 */
export const FACET_MIX: Record<DifficultyLevel, FacetMixConfig> = {
  beginner: {
    required: { career: 4, behavior: 2, technical: 12 },
    optional: { architecture: 1, security: 1, testing: 0 },
  },
  intermediate: {
    required: { career: 3, behavior: 2, technical: 10 },
    optional: { architecture: 2, security: 2, testing: 1 },
  },
  advanced: {
    required: { career: 3, behavior: 2, technical: 8 },
    optional: { architecture: 3, security: 2, testing: 2 },
  },
};

const DEFAULT_LEVEL: DifficultyLevel = 'intermediate';

export function resolveFacetMix(
  level: DifficultyLevel | null | undefined,
  limit: number,
): Record<InterviewFacet, number> {
  const cfg = FACET_MIX[level ?? DEFAULT_LEVEL] ?? FACET_MIX.intermediate;
  const raw: Partial<Record<InterviewFacet, number>> = {};
  for (const facet of INTERVIEW_FACETS) {
    const n = (cfg.required[facet] ?? 0) + (cfg.optional[facet] ?? 0);
    if (n > 0) raw[facet] = n;
  }

  const baseTotal = Object.values(raw).reduce((a, b) => a + (b ?? 0), 0) || 20;
  const scale = limit / baseTotal;
  const scaled: Record<InterviewFacet, number> = {
    career: 0,
    behavior: 0,
    technical: 0,
    architecture: 0,
    security: 0,
    testing: 0,
  };

  let allocated = 0;
  const entries = Object.entries(raw) as Array<[InterviewFacet, number]>;
  for (const [facet, count] of entries) {
    const n = Math.max(0, Math.round(count * scale));
    scaled[facet] = n;
    allocated += n;
  }

  // Adjust technical (or largest bucket) to hit exact limit.
  const delta = limit - allocated;
  if (delta !== 0) {
    const adjustFacet: InterviewFacet =
      scaled.technical > 0 ? 'technical' : (entries[0]?.[0] ?? 'technical');
    scaled[adjustFacet] = Math.max(0, scaled[adjustFacet] + delta);
  }

  return scaled;
}

/** Required floors only (scaled), used by diversify first pass. */
export function resolveRequiredFloors(
  level: DifficultyLevel | null | undefined,
  limit: number,
): Partial<Record<InterviewFacet, number>> {
  const cfg = FACET_MIX[level ?? DEFAULT_LEVEL] ?? FACET_MIX.intermediate;
  const mix = resolveFacetMix(level, limit);
  const floors: Partial<Record<InterviewFacet, number>> = {};
  for (const facet of INTERVIEW_FACETS) {
    const req = cfg.required[facet] ?? 0;
    if (req <= 0) continue;
    // Cap by scaled mix so we never ask for more than mix allows.
    floors[facet] = Math.min(
      mix[facet],
      Math.max(1, Math.round((req / 20) * limit)),
    );
  }
  return floors;
}

export function resolveOptionalTargets(
  level: DifficultyLevel | null | undefined,
  limit: number,
): Partial<Record<InterviewFacet, number>> {
  const cfg = FACET_MIX[level ?? DEFAULT_LEVEL] ?? FACET_MIX.intermediate;
  const mix = resolveFacetMix(level, limit);
  const out: Partial<Record<InterviewFacet, number>> = {};
  for (const facet of INTERVIEW_FACETS) {
    const opt = cfg.optional[facet] ?? 0;
    if (opt <= 0) continue;
    out[facet] = mix[facet]; // full scaled target includes optional portion
  }
  return out;
}
