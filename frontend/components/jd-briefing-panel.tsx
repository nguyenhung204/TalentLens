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
import type { JdMatchResult } from '@/types/jd-match';
import { useI18n } from '@/lib/i18n';
import { CvQualityRadar } from '@/components/cv-quality-radar';
import { EvidenceCard, hasHighlightableCvEvidence } from '@/components/jd-briefing/evidence-card';
import { buildDetailedSummary } from '@/components/jd-briefing/summary';

// Re-exported so existing imports from '@/components/jd-briefing-panel' keep working.
export { hasHighlightableCvEvidence, buildDetailedSummary };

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
                  href={`/jobs/${campaignId}`}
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
