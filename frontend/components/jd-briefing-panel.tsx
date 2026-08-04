'use client';

import Link from 'next/link';
import {
  CheckCircle,
  Warning,
  Quotes,
  MagnifyingGlass,
  ArrowSquareOut,
  ArrowClockwise,
  Spinner,
} from '@phosphor-icons/react';
import type { JdMatchResult, SkillEvidence } from '@/types/jd-match';
import { useI18n } from '@/lib/i18n';
import { CvQualityRadar } from '@/components/cv-quality-radar';

interface JdBriefingPanelProps {
  result: JdMatchResult;
  campaignId: string | null;
  campaignTitle: string | null;
  jdSnippet?: string | null;
  activeSkill?: string | null;
  onFocusSkill?: (skillName: string, evidence?: string) => void;
  /** Force rematch (LLM again). Shown on the campaign row when provided. */
  onRetry?: () => void;
  /** Disable retry while match/bootstrap is in progress. */
  matching?: boolean;
}

/**
 * HR assist briefing: evidence vs JD, no scores, no hire decision.
 */
export function JdBriefingPanel({
  result,
  campaignId,
  campaignTitle,
  jdSnippet,
  activeSkill = null,
  onFocusSkill,
  onRetry,
  matching = false,
}: JdBriefingPanelProps) {
  const { t } = useI18n();
  const matched = (result.skill_details ?? []).filter((s) => s.status === 'matched');
  const thin = (result.skill_details ?? []).filter((s) => s.status === 'thin');
  const missingCritical = (result.skill_details ?? []).filter(
    (s) => s.status === 'missing_critical',
  );
  const missingNice = (result.skill_details ?? []).filter(
    (s) => s.status === 'missing_nice_to_have',
  );
  const probes = (result.improvements ?? [])
    .filter((i) => i.category === 'skills_gap' || i.category === 'experience' || i.category === 'level')
    .slice(0, 6);

  const summary = buildDetailedSummary(result, t);

  return (
    <div className="space-y-6">
      <header className="space-y-2">
        <p className="text-xs font-medium uppercase tracking-wide text-accent">
          {t('cvBriefing.eyebrow')}
        </p>
        <h1 className="text-lg font-semibold text-foreground">
          {t('cvBriefing.title')}
        </h1>
        <p className="text-sm text-muted">{t('cvBriefing.subtitle')}</p>
        {campaignTitle ? (
          <div className="flex items-center justify-between gap-3">
            <p className="min-w-0 text-sm text-foreground">
              {t('cvBriefing.vsCampaign')}{' '}
              {campaignId ? (
                <Link
                  href={`/campaigns/${campaignId}`}
                  className="inline-flex items-center gap-1 font-medium text-accent hover:underline"
                >
                  {campaignTitle}
                  <ArrowSquareOut size={12} />
                </Link>
              ) : (
                <span className="font-medium">{campaignTitle}</span>
              )}
            </p>
            {onRetry ? (
              <button
                type="button"
                className="btn btn-secondary btn-sm shrink-0"
                disabled={matching}
                onClick={onRetry}
              >
                {matching ? (
                  <Spinner size={12} className="animate-spin" />
                ) : (
                  <ArrowClockwise size={12} weight="bold" />
                )}
                {t('common.retry')}
              </button>
            ) : null}
          </div>
        ) : null}
      </header>

      {jdSnippet ? (
        <section className="rounded-xl border border-border bg-surface-raised/60 p-4">
          <h2 className="text-xs font-medium uppercase tracking-wide text-muted">
            {t('cvBriefing.jdExcerpt')}
          </h2>
          <div className="mt-2 max-h-40 overflow-y-auto overscroll-contain pr-1">
            <p className="whitespace-pre-wrap text-sm leading-relaxed text-foreground/90">
              {jdSnippet}
            </p>
          </div>
        </section>
      ) : null}

      <section className="rounded-xl border border-border bg-surface p-5">
        <h2 className="text-xs font-medium uppercase tracking-wide text-muted">
          {t('cvBriefing.summary')}
        </h2>
        <div className="mt-3 space-y-3 text-sm leading-relaxed text-foreground">
          {summary.map((para, i) => (
            <p key={i}>{para}</p>
          ))}
        </div>
        <p className="mt-4 border-t border-border-subtle pt-3 text-xs text-muted">
          {t('cvBriefing.assistNote')}
        </p>
      </section>

      {result.radar_scores ? (
        <CvQualityRadar scores={result.radar_scores} />
      ) : null}

      {(result.level_match?.explanation ||
        (result.level_match?.evidence_points?.length ?? 0) > 0) && (
        <section className="rounded-xl border border-border bg-surface p-5 space-y-3">
          <h2 className="text-xs font-medium uppercase tracking-wide text-muted">
            {t('cvBriefing.level')}
          </h2>
          <p className="text-sm text-foreground">
            <span className="text-muted">{t('cvBriefing.jdLevel')}: </span>
            {result.level_match.expected_level}
            <span className="mx-2 text-muted">·</span>
            <span className="text-muted">{t('cvBriefing.cvLevel')}: </span>
            {result.level_match.detected_level}
            {result.level_match.years_detected != null ? (
              <>
                <span className="mx-2 text-muted">·</span>
                <span className="text-muted">{t('cvBriefing.yearsOnCv')}: </span>
                {result.level_match.years_detected}
              </>
            ) : null}
          </p>
          {result.level_match.explanation ? (
            <p className="text-sm leading-relaxed text-foreground">
              {result.level_match.explanation}
            </p>
          ) : null}
          {(result.level_match.evidence_points ?? []).length > 0 ? (
            <ul className="space-y-1.5">
              {result.level_match.evidence_points.map((pt) => (
                <li
                  key={pt}
                  className="flex gap-2 text-sm text-foreground"
                >
                  <Quotes size={14} className="mt-0.5 shrink-0 text-muted" />
                  <span className="min-w-0">{pt}</span>
                </li>
              ))}
            </ul>
          ) : null}
        </section>
      )}

      <section className="space-y-3">
        <div className="flex items-baseline justify-between gap-2">
          <h2 className="text-xs font-medium uppercase tracking-wide text-muted">
            {t('cvBriefing.strengths')}
          </h2>
          <span className="text-xs tabular-nums text-muted">
            {matched.length} {t('cvBriefing.skillsMatched')}
          </span>
        </div>
        {matched.length === 0 && (result.top_strengths ?? []).length === 0 ? (
          <p className="rounded-xl border border-border bg-surface p-4 text-sm text-muted">
            {t('cvBriefing.noStrengths')}
          </p>
        ) : (
          <div className="space-y-2">
            {matched.map((s) => (
              <EvidenceCard
                key={`m-${s.skill_name}`}
                skill={s}
                tone="strength"
                active={activeSkill === s.skill_name}
                onFocus={onFocusSkill}
              />
            ))}
            {(result.top_strengths ?? [])
              .filter(
                (s) =>
                  !matched.some(
                    (m) => m.skill_name.toLowerCase() === s.toLowerCase().slice(0, 40),
                  ),
              )
              .slice(0, 4)
              .map((s) => (
                <div
                  key={s}
                  className="rounded-xl border border-border bg-surface p-4 text-sm text-foreground"
                >
                  <div className="flex items-start gap-2">
                    <CheckCircle
                      size={16}
                      className="mt-0.5 shrink-0 text-success"
                      weight="fill"
                    />
                    <span>{s}</span>
                  </div>
                </div>
              ))}
          </div>
        )}
      </section>

      <section className="space-y-3">
        <div className="flex items-baseline justify-between gap-2">
          <h2 className="text-xs font-medium uppercase tracking-wide text-muted">
            {t('cvBriefing.gaps')}
          </h2>
          <span className="text-xs tabular-nums text-muted">
            {missingCritical.length + missingNice.length + thin.length}{' '}
            {t('cvBriefing.skillsMissing')}
          </span>
        </div>
        {missingCritical.length === 0 &&
        missingNice.length === 0 &&
        thin.length === 0 &&
        (result.critical_gaps ?? []).length === 0 ? (
          <p className="rounded-xl border border-border bg-surface p-4 text-sm text-muted">
            {t('cvBriefing.noGaps')}
          </p>
        ) : (
          <div className="space-y-2">
            {missingCritical.map((s) => (
              <EvidenceCard
                key={`c-${s.skill_name}`}
                skill={s}
                tone="critical"
                badge={t('cvBriefing.mustHave')}
                active={activeSkill === s.skill_name}
                onFocus={onFocusSkill}
              />
            ))}
            {thin.map((s) => (
              <EvidenceCard
                key={`t-${s.skill_name}`}
                skill={s}
                tone="critical"
                badge={t('cvBriefing.thinEvidence')}
                active={activeSkill === s.skill_name}
                onFocus={onFocusSkill}
              />
            ))}
            {missingNice.map((s) => (
              <EvidenceCard
                key={`n-${s.skill_name}`}
                skill={s}
                tone="nice"
                badge={t('cvBriefing.niceToHave')}
                active={activeSkill === s.skill_name}
                onFocus={onFocusSkill}
              />
            ))}
            {(result.critical_gaps ?? []).slice(0, 4).map((g) => (
              <div
                key={g}
                className="rounded-xl border border-border bg-surface p-4 text-sm text-foreground"
              >
                <div className="flex items-start gap-2">
                  <Warning
                    size={16}
                    className="mt-0.5 shrink-0 text-warning"
                    weight="fill"
                  />
                  <span>{g}</span>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {probes.length > 0 ? (
        <section className="space-y-3">
          <h2 className="text-xs font-medium uppercase tracking-wide text-muted">
            {t('cvBriefing.probes')}
          </h2>
          <p className="text-xs text-muted">{t('cvBriefing.probesHint')}</p>
          <ul className="space-y-2">
            {probes.map((p) => (
              <li
                key={`${p.priority}-${p.title}`}
                className="rounded-xl border border-border bg-surface p-4"
              >
                <div className="flex items-start gap-2">
                  <MagnifyingGlass
                    size={16}
                    className="mt-0.5 shrink-0 text-accent"
                  />
                  <div className="min-w-0 space-y-1">
                    <p className="text-sm font-medium text-foreground">{p.title}</p>
                    {p.description ? (
                      <p className="text-sm text-muted">{p.description}</p>
                    ) : null}
                    {p.current_state ? (
                      <p className="text-xs text-muted">
                        <span className="font-medium text-foreground">
                          {t('cvBriefing.onCv')}:{' '}
                        </span>
                        {p.current_state}
                      </p>
                    ) : null}
                    {p.suggested_change ? (
                      <p className="text-xs text-muted">
                        <span className="font-medium text-foreground">
                          {t('cvBriefing.suggest')}:{' '}
                        </span>
                        {p.suggested_change}
                      </p>
                    ) : null}
                  </div>
                </div>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}

/**
 * LLM often puts “not found on the CV” into `evidence` for gaps.
 * Those are not scroll/highlight targets — treat as empty.
 */
const ABSENCE_EVIDENCE_RE =
  /not\s+found|no\s+matching\s+evidence|no\s+evidence|absent\s+from|missing\s+from\s+(?:the\s+)?(?:cv|resume)|not\s+(?:present|mentioned|listed)\s+on|không\s+tìm|không\s+có\s+dẫn|chưa\s+(?:thấy|có)|không\s+xuất\s+hiện/i;

/** True when the skill has a CV quote/location worth jumping to. */
export function hasHighlightableCvEvidence(skill: SkillEvidence): boolean {
  const evidence = skill.evidence?.trim() ?? '';
  if (!evidence) return false;
  if (ABSENCE_EVIDENCE_RE.test(evidence)) return false;
  return true;
}

function EvidenceCard({
  skill,
  tone,
  badge,
  active = false,
  onFocus,
}: {
  skill: SkillEvidence;
  tone: 'strength' | 'critical' | 'nice';
  badge?: string;
  active?: boolean;
  onFocus?: (skillName: string, evidence?: string) => void;
}) {
  const { t } = useI18n();
  const canShowOnCv = Boolean(onFocus) && hasHighlightableCvEvidence(skill);
  const focusOnCv = () => {
    if (!canShowOnCv) return;
    onFocus?.(skill.skill_name, skill.evidence?.trim() || undefined);
  };
  const border =
    active
      ? 'border-accent ring-1 ring-accent/30'
      : tone === 'strength'
        ? 'border-success/20'
        : tone === 'critical'
          ? 'border-warning/25'
          : 'border-border';
  const Icon = tone === 'strength' ? CheckCircle : Warning;
  const iconClass =
    tone === 'strength'
      ? 'text-success'
      : tone === 'critical'
        ? 'text-warning'
        : 'text-muted';

  return (
    <article
      className={`rounded-xl border bg-surface p-4 transition-colors ${border} ${
        canShowOnCv ? 'cursor-pointer hover:border-accent/40' : ''
      }`}
      onClick={canShowOnCv ? focusOnCv : undefined}
      onKeyDown={
        canShowOnCv
          ? (e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                focusOnCv();
              }
            }
          : undefined
      }
      role={canShowOnCv ? 'button' : undefined}
      tabIndex={canShowOnCv ? 0 : undefined}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex min-w-0 items-start gap-2">
          <Icon size={16} className={`mt-0.5 shrink-0 ${iconClass}`} weight="fill" />
          <div className="min-w-0">
            <p
              className={`text-sm font-medium text-foreground ${
                canShowOnCv ? 'underline-offset-2 hover:underline hover:text-accent' : ''
              }`}
            >
              {skill.skill_name}
            </p>
            {skill.reasoning ? (
              <p className="mt-1 text-sm text-muted">{skill.reasoning}</p>
            ) : null}
          </div>
        </div>
        {badge ? (
          <span className="rounded-full border border-border px-2 py-0.5 text-[10px] font-medium uppercase tracking-wide text-muted">
            {badge}
          </span>
        ) : null}
      </div>
      {hasHighlightableCvEvidence(skill) ? (
        <blockquote
          className={`mt-3 flex gap-2 rounded-md bg-surface-raised px-3 py-2 text-xs leading-relaxed text-foreground ${
            canShowOnCv
              ? 'ring-0 transition-shadow hover:ring-1 hover:ring-accent/35'
              : ''
          }`}
          onClick={
            canShowOnCv
              ? (e) => {
                  e.stopPropagation();
                  focusOnCv();
                }
              : undefined
          }
        >
          <Quotes size={12} className="mt-0.5 shrink-0 text-muted" />
          <span className="min-w-0 whitespace-pre-wrap">{skill.evidence}</span>
        </blockquote>
      ) : skill.status.startsWith('missing') ? (
        <p className="mt-2 text-xs text-muted">{t('cvBriefing.missingFromCv')}</p>
      ) : tone !== 'strength' ? (
        <p className="mt-2 text-xs text-muted">{t('cvBriefing.noEvidence')}</p>
      ) : null}
      {skill.source_section || canShowOnCv ? (
        <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px] uppercase tracking-wide text-muted">
          {skill.source_section ? (
            <span>{sourceSectionLabel(skill.source_section, t)}</span>
          ) : null}
          {canShowOnCv ? (
            <span className="normal-case tracking-normal text-accent">
              {t('cvBriefing.showOnCv')}
            </span>
          ) : null}
        </div>
      ) : null}
    </article>
  );
}

const SOURCE_SECTION_KEYS = {
  experience: 'cvBriefing.source.experience',
  projects: 'cvBriefing.source.projects',
  summary: 'cvBriefing.source.summary',
  education: 'cvBriefing.source.education',
  skills: 'cvBriefing.source.skills',
} as const;

/** Map schema source_section enum → UI label; unknown values stay as-is. */
function sourceSectionLabel(
  section: string,
  t: (key: string) => string,
): string {
  const key =
    SOURCE_SECTION_KEYS[section as keyof typeof SOURCE_SECTION_KEYS];
  return key ? t(key) : section;
}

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
