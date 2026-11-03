'use client';

import { CheckCircle, Warning, Quotes } from '@phosphor-icons/react';
import type { SkillEvidence } from '@/types/jd-match';
import { useI18n } from '@/lib/i18n';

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

export function EvidenceCard({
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
