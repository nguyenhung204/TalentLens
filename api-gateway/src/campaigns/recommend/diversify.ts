import {
  resolveFacetMix,
  resolveOptionalTargets,
  resolveRequiredFloors,
} from './facet-mix';
import { HR_GROUP_TAG_PREFIX, isDevopsHeavyRole } from './map-hr-groups';
import type { DifficultyLevel, InterviewFacet, ScoredQuestion } from './types';

const MAX_PER_TECH_TAG = 3;
const MAX_PER_CATEGORY = 2;
/** Even when relaxing category caps, never flood a single bank category. */
const HARD_MAX_PER_CATEGORY = 4;
/** Soft cap for Git on non-DevOps roles (absolute, never relaxed). */
const GIT_HARD_CAP_NON_DEVOPS = 3;
/** Soft cap for devops hr-group share when role is not DevOps-primary. */
const DEVOPS_SHARE_NON_PRIMARY = 0.2;

interface SelectionState {
  selectedIds: Set<string>;
  devopsCount: number;
}

function primaryTechTag(q: ScoredQuestion): string | null {
  const tags = Array.isArray(q.tags) ? q.tags : [];
  for (const tag of tags) {
    const t = String(tag).toLowerCase();
    if (
      t.startsWith('source:') ||
      t.startsWith('facet:') ||
      t.startsWith(HR_GROUP_TAG_PREFIX)
    ) {
      continue;
    }
    return t;
  }
  for (const tag of tags) {
    const t = String(tag).toLowerCase();
    if (!t.startsWith(HR_GROUP_TAG_PREFIX)) continue;
    const group = t.slice(HR_GROUP_TAG_PREFIX.length);
    if (group && group !== 'career') return t;
  }
  return null;
}

function categoryKey(q: ScoredQuestion): string {
  return String(q.category ?? '').toLowerCase() || '__none__';
}

function isGitCategory(cat: string): boolean {
  return cat === 'git' || cat.startsWith('git');
}

function hasDevopsGroup(q: ScoredQuestion): boolean {
  const tags = Array.isArray(q.tags) ? q.tags : [];
  return tags.some(
    (t) => String(t).toLowerCase() === `${HR_GROUP_TAG_PREFIX}devops`,
  );
}

function canTake(
  q: ScoredQuestion,
  selection: SelectionState,
  tagCounts: Map<string, number>,
  catCounts: Map<string, number>,
  relaxCategory: boolean,
  opts: { devopsPrimary: boolean; limit: number },
): boolean {
  if (selection.selectedIds.has(q.id)) return false;

  const tag = primaryTechTag(q);
  if (tag && (tagCounts.get(tag) ?? 0) >= MAX_PER_TECH_TAG) return false;

  const cat = categoryKey(q);
  if (cat !== '__none__') {
    const count = catCounts.get(cat) ?? 0;
    const softMax = relaxCategory ? HARD_MAX_PER_CATEGORY : MAX_PER_CATEGORY;
    if (count >= softMax) return false;

    if (
      !opts.devopsPrimary &&
      isGitCategory(cat) &&
      count >= GIT_HARD_CAP_NON_DEVOPS
    ) {
      return false;
    }
  }

  if (!opts.devopsPrimary && hasDevopsGroup(q)) {
    const cap = Math.max(2, Math.ceil(opts.limit * DEVOPS_SHARE_NON_PRIMARY));
    if (selection.devopsCount >= cap) return false;
  }

  return true;
}

function take(
  q: ScoredQuestion,
  selected: ScoredQuestion[],
  selection: SelectionState,
  tagCounts: Map<string, number>,
  catCounts: Map<string, number>,
): void {
  selected.push(q);
  selection.selectedIds.add(q.id);
  if (hasDevopsGroup(q)) {
    selection.devopsCount += 1;
  }
  const tag = primaryTechTag(q);
  if (tag) tagCounts.set(tag, (tagCounts.get(tag) ?? 0) + 1);
  const cat = categoryKey(q);
  if (cat !== '__none__') catCounts.set(cat, (catCounts.get(cat) ?? 0) + 1);
}

function byScoreDesc(a: ScoredQuestion, b: ScoredQuestion): number {
  return b.recommendation_score - a.recommendation_score;
}

/**
 * Greedy diversify: required facet floors → optional targets → fill to limit.
 * Pass 2 soft-relaxes category (still respects hard git/devops caps).
 */
export function diversifyQuestions(
  scored: ScoredQuestion[],
  limit: number,
  level: DifficultyLevel | null,
  roleTitle = '',
): { selected: ScoredQuestion[]; facetMix: Record<string, number> } {
  const facetMix = resolveFacetMix(level, limit);
  const required = resolveRequiredFloors(level, limit);
  const optionalTargets = resolveOptionalTargets(level, limit);
  const devopsPrimary = isDevopsHeavyRole(roleTitle);
  const takeOpts = { devopsPrimary, limit };

  const pool = [...scored].sort(byScoreDesc);
  const selected: ScoredQuestion[] = [];
  const selection: SelectionState = {
    selectedIds: new Set<string>(),
    devopsCount: 0,
  };
  const tagCounts = new Map<string, number>();
  const catCounts = new Map<string, number>();
  const facetCounts: Partial<Record<InterviewFacet, number>> = {};

  const countFacet = (f: InterviewFacet) => facetCounts[f] ?? 0;

  const pickForFacet = (
    facet: InterviewFacet,
    need: number,
    relaxCategory: boolean,
  ) => {
    if (need <= 0 || selected.length >= limit) return;
    for (const q of pool) {
      if (selected.length >= limit) break;
      if (q.interview_facet !== facet) continue;
      if (
        !canTake(q, selection, tagCounts, catCounts, relaxCategory, takeOpts)
      ) {
        continue;
      }
      take(q, selected, selection, tagCounts, catCounts);
      facetCounts[facet] = countFacet(facet) + 1;
      if (countFacet(facet) >= need) break;
    }
  };

  for (const [facet, floor] of Object.entries(required) as Array<
    [InterviewFacet, number]
  >) {
    // Soft relax for floors, but hard caps still apply.
    pickForFacet(facet, floor, true);
  }

  for (const [facet, target] of Object.entries(optionalTargets) as Array<
    [InterviewFacet, number]
  >) {
    const need = Math.max(0, target - countFacet(facet));
    pickForFacet(facet, need, false);
  }

  const fillRest = (relaxCategory: boolean) => {
    for (const q of pool) {
      if (selected.length >= limit) break;
      if (
        !canTake(q, selection, tagCounts, catCounts, relaxCategory, takeOpts)
      ) {
        continue;
      }
      const softCap = facetMix[q.interview_facet] ?? limit;
      if (
        countFacet(q.interview_facet) >= softCap &&
        selected.length < limit * 0.85
      ) {
        continue;
      }
      take(q, selected, selection, tagCounts, catCounts);
      facetCounts[q.interview_facet] = countFacet(q.interview_facet) + 1;
    }
  };

  fillRest(false);
  if (selected.length < limit) fillRest(true);

  return { selected, facetMix };
}
