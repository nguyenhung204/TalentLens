import { extractHrGroup } from '@/lib/question-bank';

const DIFFICULTY_KEYS = new Set(['beginner', 'intermediate', 'advanced']);

/** Tags/categories that are internal or too technical for HR UI. */
export function isInternalTag(tag: string): boolean {
  const t = tag.trim().toLowerCase();
  if (!t) return true;
  if (t.startsWith('hr-group:')) return true;
  if (t.startsWith('facet:')) return true;
  if (t.startsWith('source:') || t.startsWith('source-id:')) return true;
  if (DIFFICULTY_KEYS.has(t)) return true;
  return false;
}

export function humanDifficultyKey(
  difficulty: string | null | undefined,
): 'beginner' | 'intermediate' | 'advanced' | null {
  const d = String(difficulty ?? '').toLowerCase();
  if (d === 'beginner' || d === 'intermediate' || d === 'advanced') return d;
  return null;
}

/**
 * Pick a short, HR-safe topic label from category / tags (no hr-group noise).
 */
export function humanTopicLabel(input: {
  category?: string | null;
  tags?: string[] | null;
}): string | null {
  const cat = String(input.category ?? '').trim();
  if (cat && !isInternalTag(cat) && !DIFFICULTY_KEYS.has(cat.toLowerCase())) {
    // Prefer readable category; skip kebab noise like career-non-tech → title-ish
    if (/^[a-z0-9]+(?:-[a-z0-9]+)*$/i.test(cat) && cat.includes('-')) {
      // Too slug-like for HR — skip unless short
      if (cat.length > 18) return null;
    }
    return cat;
  }
  const tags = input.tags ?? [];
  for (const tag of tags) {
    if (isInternalTag(tag)) continue;
    if (extractHrGroup([tag])) continue;
    const clean = tag.trim();
    if (clean.length <= 24 && !clean.includes(':')) return clean;
  }
  return null;
}
