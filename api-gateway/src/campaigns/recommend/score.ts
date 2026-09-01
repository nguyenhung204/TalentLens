import {
  HR_GROUP_TAG_PREFIX,
  SUPPORTING_HR_GROUPS,
  isDevopsHeavyRole,
  primaryHrGroupsFromTitle,
} from './map-hr-groups';
import { assignFacet } from './facet';
import type { JobProfile, QuestionBankRow, ScoredQuestion } from './types';

/** Categories that often appear as tooling mentions in any eng JD — do not full-boost. */
const WEAK_CATEGORY_SCORE = new Set([
  'git',
  'linux',
  'networking',
  'os',
  'shell',
  'bash',
  'workflow-branching',
  'commits-history',
  'merge-rebase',
  'recovery-time-travel',
  'advanced-workflows',
]);

function tagsOf(row: QuestionBankRow): string[] {
  return Array.isArray(row.tags)
    ? row.tags.map((t) => String(t).toLowerCase())
    : [];
}

function textBlob(row: QuestionBankRow): string {
  return [
    String(row.question_text_en ?? ''),
    String(row.question_text_vi ?? ''),
    String(row.category ?? ''),
    tagsOf(row).join(' '),
  ]
    .join(' ')
    .toLowerCase();
}

function competencyScore(row: QuestionBankRow, competencies: string[]): number {
  if (!competencies.length) return 0;
  const blob = textBlob(row);
  let hits = 0;
  for (const c of competencies) {
    const needle = c.toLowerCase();
    if (needle.length >= 2 && blob.includes(needle)) hits += 1;
  }
  return Math.min(1, hits / Math.max(1, Math.min(competencies.length, 6)));
}

function keywordScore(row: QuestionBankRow, keywords: string[]): number {
  if (!keywords.length) return 0;
  const blob = textBlob(row);
  let hits = 0;
  for (const k of keywords) {
    const needle = k.toLowerCase();
    if (needle.length >= 2 && blob.includes(needle)) hits += 1;
  }
  return Math.min(1, hits / Math.max(1, Math.min(keywords.length, 8)));
}

/**
 * Category boost. Tooling categories like `git` only get a weak score unless
 * the role is DevOps-primary — otherwise every eng JD that mentions "use Git"
 * would flood recommendations with Git deep-dives.
 */
function categoryScore(
  row: QuestionBankRow,
  profile: JobProfile,
  devopsPrimary: boolean,
): number {
  const cat = String(row.category ?? '').toLowerCase();
  if (!cat) return 0;
  const hay =
    `${profile.title} ${profile.descriptionText} ${profile.keywords.join(' ')}`.toLowerCase();

  const weak =
    WEAK_CATEGORY_SCORE.has(cat) ||
    [...WEAK_CATEGORY_SCORE].some((w) => cat.includes(w));

  let raw = 0;
  if (hay.includes(cat)) raw = 1;
  else {
    const tokens = cat.split(/[-_\s]+/).filter((t) => t.length > 2);
    if (tokens.length) {
      const hit = tokens.filter((t) => hay.includes(t)).length;
      raw = hit / tokens.length;
    }
  }

  if (weak && !devopsPrimary) {
    return Math.min(raw, 0.2);
  }
  return raw;
}

function difficultyScore(
  row: QuestionBankRow,
  level: JobProfile['inferredLevel'],
): number {
  if (!level) return 0.5;
  const d = String(row.difficulty ?? '').toLowerCase();
  if (!d) return 0.4;
  if (d === level) return 1;
  if (
    (level === 'beginner' && d === 'intermediate') ||
    (level === 'advanced' && d === 'intermediate') ||
    (level === 'intermediate' && (d === 'beginner' || d === 'advanced'))
  ) {
    return 0.55;
  }
  return 0.2;
}

function groupScore(
  row: QuestionBankRow,
  jdGroups: string[],
  primaryGroups: string[],
): number {
  if (!jdGroups.length) return 0.3;
  const tags = tagsOf(row);
  let hits = 0;
  for (const g of jdGroups) {
    if (!tags.includes(`${HR_GROUP_TAG_PREFIX}${g}`.toLowerCase())) continue;
    // Primary role groups weigh more than supporting devops/messaging.
    hits +=
      primaryGroups.includes(g) || !SUPPORTING_HR_GROUPS.has(g) ? 1 : 0.35;
  }
  if (tags.includes(`${HR_GROUP_TAG_PREFIX}career`)) hits += 0.5;
  return Math.min(1, hits / Math.max(1, Math.min(jdGroups.length, 4)));
}

function isGitHeavyQuestion(row: QuestionBankRow): boolean {
  const cat = String(row.category ?? '').toLowerCase();
  if (cat === 'git' || cat.startsWith('git')) return true;
  const blob = textBlob(row);
  const gitTopic =
    /\b(git\s+flow|rebase|submodule|git\s+lfs|force-?push|bisect|cherry-?pick|commitlint|codeowners)\b/i.test(
      blob,
    );
  const tags = tagsOf(row);
  const gitTag = tags.some(
    (t) =>
      t === 'git' ||
      t.startsWith('git-') ||
      t.includes('workflow-branching') ||
      t.includes('merge-rebase') ||
      t.includes('commits-history'),
  );
  return gitTopic || gitTag;
}

export function scoreQuestions(
  rows: QuestionBankRow[],
  profile: JobProfile,
  jdGroups: string[],
): ScoredQuestion[] {
  const devopsPrimary = isDevopsHeavyRole(profile.title);
  const primaryGroups = primaryHrGroupsFromTitle(profile.title);
  const primary =
    primaryGroups.length > 0
      ? primaryGroups
      : jdGroups.filter((g) => !SUPPORTING_HR_GROUPS.has(g));

  return rows.map((row) => {
    const competency = competencyScore(row, profile.competencies);
    const keyword = keywordScore(row, profile.keywords);
    const category = categoryScore(row, profile, devopsPrimary);
    const difficulty = difficultyScore(row, profile.inferredLevel);
    const group = groupScore(row, jdGroups, primary);

    let recommendation_score =
      competency * 0.5 +
      keyword * 0.25 +
      category * 0.1 +
      difficulty * 0.08 +
      group * 0.07;

    // Soft penalty: Git deep-dives on non-DevOps roles even if "GIT" appears in JD.
    if (!devopsPrimary && isGitHeavyQuestion(row)) {
      recommendation_score *= 0.35;
    }

    const { facet, confidence } = assignFacet(row);
    return {
      ...row,
      recommendation_score: Math.round(recommendation_score * 1000) / 1000,
      interview_facet: facet,
      facet_confidence: confidence,
    };
  });
}
