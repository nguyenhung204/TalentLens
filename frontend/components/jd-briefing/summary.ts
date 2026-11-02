import type { JdMatchResult } from '@/types/jd-match';

/** Exported for unit tests — keep LLM opening intact; no sentence-boundary chops. */
export function buildDetailedSummary(
  result: JdMatchResult,
  t: (key: string) => string,
): string[] {
  const matched = (result.skill_details ?? []).filter((s) => s.status === 'matched');
  const missing = (result.skill_details ?? []).filter((s) =>
    (s.status ?? '').startsWith('missing'),
  );
  const thin = (result.skill_details ?? []).filter((s) => s.status === 'thin');
  const paras: string[] = [];

  const verdict = (result.summary_verdict ?? '').trim();
  if (verdict) {
    // Keep the full LLM verdict. Only split on blank lines / newlines so
    // Vietnamese decimals, abbreviations, and the opening sentence are preserved.
    const blocks = verdict
      .split(/\n+/)
      .map((block) => block.trim())
      .filter(Boolean);
    paras.push(...(blocks.length > 0 ? blocks : [verdict]));
  }

  const level = result.level_match;
  if (level?.explanation) {
    paras.push(
      `${t('cvBriefing.summaryLevel')}: ${level.expected_level} → ${level.detected_level}. ${level.explanation}`,
    );
  }

  if (matched.length > 0) {
    const names = matched
      .slice(0, 8)
      .map((s) => s.skill_name)
      .join(', ');
    paras.push(
      `${t('cvBriefing.summaryMatched')} (${matched.length}): ${names}.`,
    );
  }

  if (missing.length > 0) {
    const names = missing
      .slice(0, 8)
      .map((s) => s.skill_name)
      .join(', ');
    paras.push(
      `${t('cvBriefing.summaryMissing')} (${missing.length}): ${names}. ${t('cvBriefing.summaryMissingHint')}`,
    );
  }

  if (thin.length > 0) {
    const names = thin
      .slice(0, 8)
      .map((s) => s.skill_name)
      .join(', ');
    paras.push(
      `${t('cvBriefing.summaryThin')} (${thin.length}): ${names}.`,
    );
  }

  if ((result.critical_gaps ?? []).length > 0 && missing.length === 0 && thin.length === 0) {
    paras.push(
      `${t('cvBriefing.summaryGaps')}: ${result.critical_gaps.slice(0, 3).join('; ')}.`,
    );
  }

  if (paras.length === 0) {
    paras.push(t('cvBriefing.summaryEmpty'));
  }

  return paras;
}
