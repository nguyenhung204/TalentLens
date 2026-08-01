'use client';

import Link from 'next/link';
import { ArrowSquareOut } from '@phosphor-icons/react';
import type { TFunction } from '@/lib/i18n';
import { competencySeries, scoreTone } from '@/lib/report-model';
import type { CvAnalysisResult, HrBriefing, SkillAssessment } from '@/types/cv-analysis';
import type { ReportTone } from '@/types/report';
import {
  BulletList,
  EmptyNote,
  Eyebrow,
  Pill,
  ReportCard,
  ScoreBar,
  ScoreBarChart,
  SectionTitle,
  TONE_TEXT,
} from './primitives';

interface Props {
  t: TFunction;
  cvAnalysis: CvAnalysisResult | null;
  briefing: HrBriefing | null;
  cvDocumentId: string | null;
  cvFilename: string | null;
}

const RECOMMENDATION_TONE: Record<string, ReportTone> = {
  advance: 'good',
  interview: 'fair',
  hold: 'fair',
  reject: 'poor',
};

const BUCKET_TONE: Record<string, ReportTone> = {
  'well-evidenced': 'good',
  implicit: 'fair',
  unsupported: 'poor',
};

/**
 * Tier 4: what the CV claims versus what the JD requires. Kept separate from
 * the interview score so HR can see which signal each conclusion came from.
 */
export function TabCvFit({
  t,
  cvAnalysis,
  briefing,
  cvDocumentId,
  cvFilename,
}: Props) {
  if (!cvDocumentId) {
    return <EmptyNote>{t('review.noCv')}</EmptyNote>;
  }

  if (!cvAnalysis || !briefing) {
    return (
      <div className="space-y-3">
        <SectionTitle>{t('review.cvProfile')}</SectionTitle>
        <p className="text-sm text-foreground">
          {t('review.cvAttached', { filename: cvFilename ?? 'CV' })}
        </p>
        <FullAnalysisLink t={t} cvDocumentId={cvDocumentId} />
      </div>
    );
  }

  const jobMatch = cvAnalysis.job_match_report;
  const hasJd = jobMatch != null || briefing.fit_score != null;
  const competency = competencySeries(cvAnalysis);
  const primaryDomain = cvAnalysis.competency_profile?.primary_domain ?? null;
  const recommendation = String(briefing.hire_recommendation ?? '');

  const skillRows: { skill: SkillAssessment; bucket: string }[] = [
    ...(cvAnalysis.skills_analysis?.well_evidenced ?? []).map((skill) => ({
      skill,
      bucket: 'well-evidenced',
    })),
    ...(cvAnalysis.skills_analysis?.implicit ?? []).map((skill) => ({
      skill,
      bucket: 'implicit',
    })),
    ...(cvAnalysis.skills_analysis?.unsupported ?? []).map((skill) => ({
      skill,
      bucket: 'unsupported',
    })),
  ];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <SectionTitle>
          {hasJd ? t('review.cvJdDeepDive') : t('review.cvProfile')}
        </SectionTitle>
        <FullAnalysisLink t={t} cvDocumentId={cvDocumentId} />
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <ReportCard>
          <Eyebrow>{t('review.roleDetected')}</Eyebrow>
          {primaryDomain ? (
            <>
              <p className="mt-1 text-sm font-medium text-foreground">
                {primaryDomain.domain}
              </p>
              <p className="text-xs capitalize text-muted">
                {primaryDomain.proficiency_level} ·{' '}
                {t('review.confidence')}{' '}
                {Math.round((primaryDomain.confidence_score ?? 0) * 100)}%
              </p>
            </>
          ) : (
            <p className="mt-1 text-sm text-muted">
              {t('review.insufficientEvidence')}
            </p>
          )}
        </ReportCard>

        <ReportCard>
          <Eyebrow>{t('review.jdMatch')}</Eyebrow>
          {hasJd ? (
            <>
              <p className="font-report-mono mt-1 text-lg font-medium tabular-nums text-foreground">
                {Math.round(
                  jobMatch?.overall_job_match_score ?? briefing.fit_score ?? 0,
                )}
                %
              </p>
              <div className="mt-1.5">
                <ScoreBar
                  value={jobMatch?.overall_job_match_score ?? briefing.fit_score ?? 0}
                  max={100}
                  tone={scoreTone(
                    ((jobMatch?.overall_job_match_score ??
                      briefing.fit_score ??
                      0) as number) / 10,
                  )}
                />
              </div>
            </>
          ) : (
            <p className="mt-1 text-sm text-muted">{t('review.noJdAttached')}</p>
          )}
        </ReportCard>

        <ReportCard>
          <Eyebrow>{t('review.cvDecision')}</Eyebrow>
          <div className="mt-1">
            {recommendation ? (
              <Pill tone={RECOMMENDATION_TONE[recommendation] ?? 'neutral'}>
                {t(
                  `cvAnalysis.rec.${recommendation}` as 'cvAnalysis.rec.interview',
                )}
              </Pill>
            ) : (
              <p className="text-sm text-muted">—</p>
            )}
          </div>
          <p className="mt-1.5 text-xs text-muted">
            {t('review.cvDecisionHint')}
          </p>
        </ReportCard>
      </div>

      {briefing.recommendation_rationale && (
        <p className="text-[13px] leading-relaxed text-muted">
          {briefing.recommendation_rationale}
        </p>
      )}

      {jobMatch && (
        <ReportCard>
          <Eyebrow>{t('review.jdMatchBreakdown')}</Eyebrow>
          <div className="mt-3">
            <ScoreBarChart
              max={100}
              unit="%"
              emptyLabel={t('review.noJdAttached')}
              data={[
                {
                  key: 'skills',
                  label: t('review.jdSkills'),
                  score: jobMatch.skills_match_percentage,
                  tone: scoreTone(jobMatch.skills_match_percentage / 10),
                },
                {
                  key: 'responsibility',
                  label: t('review.jdResponsibility'),
                  score: jobMatch.responsibility_match_percentage,
                  tone: scoreTone(jobMatch.responsibility_match_percentage / 10),
                },
                {
                  key: 'keyword',
                  label: t('review.jdKeyword'),
                  score: jobMatch.keyword_match_percentage,
                  tone: scoreTone(jobMatch.keyword_match_percentage / 10),
                },
              ]}
            />
          </div>
        </ReportCard>
      )}

      {competency.length > 0 && (
        <ReportCard>
          <Eyebrow>{t('review.competencySnapshot')}</Eyebrow>
          <p className="mt-1 text-xs text-muted">{t('review.competencyHint')}</p>
          <div className="mt-3">
            <ScoreBarChart
              data={competency}
              emptyLabel={t('review.insufficientEvidence')}
            />
          </div>
        </ReportCard>
      )}

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <ReportCard>
          <Eyebrow>{t('review.topStrengths')}</Eyebrow>
          <div className="mt-2">
            {briefing.top_strengths.length > 0 ? (
              <BulletList
                tone="good"
                items={briefing.top_strengths.map((strength) =>
                  strength.claim.replace(/^Well-evidenced skill:\s*/i, ''),
                )}
              />
            ) : (
              <p className="text-[13px] text-muted">—</p>
            )}
          </div>
        </ReportCard>

        <ReportCard>
          <Eyebrow>{t('review.jdGaps')}</Eyebrow>
          <div className="mt-2">
            {briefing.jd_gaps.length > 0 ? (
              <BulletList
                tone="poor"
                items={briefing.jd_gaps.map(
                  (gap) => `${gap.requirement} (${gap.importance})`,
                )}
              />
            ) : (
              <p className="text-[13px] text-muted">
                {hasJd ? t('review.noGaps') : t('review.noJdAttached')}
              </p>
            )}
          </div>
        </ReportCard>
      </div>

      {(briefing.risk_flags.length > 0 || briefing.interview_probes.length > 0) && (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          {briefing.risk_flags.length > 0 && (
            <ReportCard>
              <Eyebrow>{t('review.riskFlags')}</Eyebrow>
              <ul className="mt-2 space-y-2">
                {briefing.risk_flags.map((flag, index) => (
                  <li key={index} className="text-[12.5px] leading-snug">
                    <span className="font-medium capitalize text-warning">
                      {flag.severity}
                    </span>
                    <span className="text-foreground"> — {flag.description}</span>
                  </li>
                ))}
              </ul>
            </ReportCard>
          )}
          {briefing.interview_probes.length > 0 && (
            <ReportCard>
              <Eyebrow>{t('review.interviewProbes')}</Eyebrow>
              <ul className="mt-2 space-y-2">
                {briefing.interview_probes.map((probe, index) => (
                  <li key={index} className="text-[12.5px] leading-snug">
                    <span className="font-medium text-foreground">
                      {probe.question}
                    </span>
                    {probe.why && <span className="text-muted"> — {probe.why}</span>}
                  </li>
                ))}
              </ul>
            </ReportCard>
          )}
        </div>
      )}

      {skillRows.length > 0 && (
        <div className="overflow-hidden rounded-md border border-border bg-surface">
          <div className="border-b border-border px-4 py-3">
            <Eyebrow>{t('review.skillsCredibility')}</Eyebrow>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-[12.5px]">
              <caption className="sr-only">{t('review.skillsCredibility')}</caption>
              <thead className="bg-surface-raised text-xs uppercase tracking-wide text-muted">
                <tr>
                  <th scope="col" className="px-4 py-2 text-left font-medium">
                    {t('review.skillName')}
                  </th>
                  <th scope="col" className="px-4 py-2 text-left font-medium">
                    {t('review.skillEvidence')}
                  </th>
                  <th scope="col" className="px-4 py-2 text-left font-medium">
                    {t('review.skillSource')}
                  </th>
                </tr>
              </thead>
              <tbody>
                {skillRows.map(({ skill, bucket }) => (
                  <tr
                    key={`${bucket}-${skill.skill_name}`}
                    className="border-t border-border-subtle"
                  >
                    <td className="px-4 py-2 text-foreground">{skill.skill_name}</td>
                    <td
                      className={`px-4 py-2 ${TONE_TEXT[BUCKET_TONE[bucket] ?? 'neutral']}`}
                    >
                      {bucket === 'well-evidenced'
                        ? t('review.skillWellEvidenced')
                        : bucket === 'unsupported'
                          ? t('review.skillUnsupported')
                          : t('review.skillImplicit')}
                    </td>
                    <td className="px-4 py-2 text-muted">
                      {skill.evidence?.[0]?.evidence_type ?? 'CV'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}

function FullAnalysisLink({
  t,
  cvDocumentId,
}: {
  t: TFunction;
  cvDocumentId: string;
}) {
  return (
    <Link
      href={`/cv/${cvDocumentId}/analysis`}
      className="inline-flex items-center gap-1.5 text-xs font-medium text-accent hover:underline"
    >
      {t('review.viewFullCvAnalysis')}
      <ArrowSquareOut size={13} aria-hidden />
    </Link>
  );
}
