'use client';

import Link from 'next/link';
import {
  ArrowSquareOut,
  CheckCircle,
  Warning,
  MagnifyingGlass,
  FileText,
} from '@phosphor-icons/react';
import type { TFunction } from '@/lib/i18n';
import { scoreTone } from '@/lib/report-model';
import type { CvAnalysisResult, HrBriefing } from '@/types/cv-analysis';
import type { JdMatchResult } from '@/types/jd-match';
import {
  EmptyNote,
  Eyebrow,
  ReportCard,
  ScoreBar,
  SectionTitle,
} from './primitives';
import { buildDetailedSummary } from '@/components/jd-briefing-panel';

interface Props {
  t: TFunction;
  cvAnalysis: CvAnalysisResult | null;
  jdMatch?: JdMatchResult | null;
  briefing: HrBriefing | null;
  cvDocumentId: string | null;
  cvFilename: string | null;
}

export function TabCvFit({
  t,
  cvAnalysis,
  jdMatch = null,
  briefing,
  cvDocumentId,
  cvFilename,
}: Props) {
  if (!cvDocumentId) {
    return <EmptyNote>{t('review.noCv')}</EmptyNote>;
  }

  // If neither JD match nor legacy analysis exists yet
  if (!jdMatch && !cvAnalysis) {
    return (
      <div className="space-y-4">
        <SectionTitle>{t('review.cvProfile')}</SectionTitle>
        <p className="text-[13px] text-foreground">
          {t('review.cvAttached', { filename: cvFilename ?? 'CV' })}
        </p>
        <FullAnalysisLink t={t} cvDocumentId={cvDocumentId} />
      </div>
    );
  }

  // --- Source of Truth: jdMatch (from GET /cv/:id/match) ---
  if (jdMatch) {
    const matched = (jdMatch.skill_details ?? []).filter((s) => s.status === 'matched');
    const thin = (jdMatch.skill_details ?? []).filter((s) => s.status === 'thin');
    const missingCritical = (jdMatch.skill_details ?? []).filter(
      (s) => s.status === 'missing_critical',
    );
    const missingNice = (jdMatch.skill_details ?? []).filter(
      (s) => s.status === 'missing_nice_to_have',
    );
    const rawScore = typeof jdMatch.overall_score === 'object' ? jdMatch.overall_score?.score : jdMatch.overall_score;
    const overallScore = Math.round(rawScore ?? 0);
    const summaryParas = buildDetailedSummary(jdMatch, (key: string) => t(key as Parameters<TFunction>[0]));
    const probes = (jdMatch.improvements ?? [])
      .filter((i) => i.category === 'skills_gap' || i.category === 'experience' || i.category === 'level')
      .slice(0, 4);

    return (
      <div className="space-y-6">
        {/* Header & CTA */}
        <div className="flex flex-wrap items-baseline justify-between gap-3 border-b border-border pb-4">
          <div>
            <SectionTitle>{t('review.cvJdDeepDive')}</SectionTitle>
            <p className="mt-1 text-[12.5px] text-muted">
              {cvFilename ? `${cvFilename} · ` : ''}
              {t('cvBriefing.subtitle')}
            </p>
          </div>
          <FullAnalysisLink t={t} cvDocumentId={cvDocumentId} />
        </div>

        {/* 3-card KPI Overview */}
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          {/* Match Score */}
          <ReportCard>
            <Eyebrow>{t('review.jdMatch')}</Eyebrow>
            <div className="mt-2 flex items-baseline gap-2">
              <span className="font-report-mono text-[26px] font-bold tabular-nums text-foreground">
                {overallScore}%
              </span>
              <span className="text-[12px] text-muted">/ 100%</span>
            </div>
            <div className="mt-2">
              <ScoreBar
                value={overallScore}
                max={100}
                tone={scoreTone(overallScore / 10)}
              />
            </div>
          </ReportCard>

          {/* Level Fit */}
          <ReportCard>
            <Eyebrow>{t('cvBriefing.level')}</Eyebrow>
            {jdMatch.level_match ? (
              <div className="mt-2 space-y-1">
                <p className="text-[13px] font-medium text-foreground">
                  {jdMatch.level_match.detected_level || t('common.unknown')}
                  <span className="mx-1.5 text-muted">/</span>
                  <span className="text-muted">{jdMatch.level_match.expected_level || 'JD'}</span>
                </p>
                {jdMatch.level_match.years_detected != null && (
                  <p className="text-[11.5px] text-muted">
                    {t('cvBriefing.yearsOnCv')}: {jdMatch.level_match.years_detected}{' '}
                    {t('cvBriefing.years')}
                  </p>
                )}
              </div>
            ) : (
              <p className="mt-2 text-[13px] italic text-muted">-</p>
            )}
          </ReportCard>

          {/* Skills Breakdown Counts */}
          <ReportCard>
            <Eyebrow>{t('review.skillsCredibility')}</Eyebrow>
            <div className="mt-2 flex items-center gap-3">
              <div className="flex items-center gap-1 text-[13px] text-success">
                <CheckCircle size={15} weight="fill" />
                <span className="font-semibold tabular-nums">{matched.length}</span>
                <span className="text-[11.5px] text-muted">{t('cvBriefing.statusMatched')}</span>
              </div>
              <div className="flex items-center gap-1 text-[13px] text-warning">
                <Warning size={15} weight="fill" />
                <span className="font-semibold tabular-nums">{missingCritical.length + thin.length}</span>
                <span className="text-[11.5px] text-muted">{t('cvBriefing.statusMissing')}</span>
              </div>
            </div>
          </ReportCard>
        </div>

        {/* Executive Summary (CV/JD Match Verdict) */}
        {summaryParas.length > 0 && (
          <ReportCard>
            <Eyebrow>{t('cvBriefing.summary')}</Eyebrow>
            <div className="mt-3 space-y-2.5 text-[13px] leading-relaxed text-foreground">
              {summaryParas.map((para, i) => (
                <p key={i}>{para}</p>
              ))}
            </div>
          </ReportCard>
        )}

        {/* Strengths & Gaps (2 columns) */}
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          {/* Top Strengths */}
          <ReportCard>
            <div className="flex items-center gap-1.5">
              <CheckCircle size={16} className="text-success" weight="fill" />
              <Eyebrow>{t('review.topStrengths')}</Eyebrow>
            </div>
            <div className="mt-3 space-y-2">
              {matched.length > 0 ? (
                matched.slice(0, 5).map((s) => (
                  <div
                    key={s.skill_name}
                    className="rounded-lg border border-border bg-surface-raised p-2.5 text-[12.5px]"
                  >
                    <p className="font-medium text-foreground">{s.skill_name}</p>
                    {s.evidence && (
                      <p className="mt-1 line-clamp-2 text-[11.5px] text-muted italic">
                        &ldquo;{s.evidence}&rdquo;
                      </p>
                    )}
                  </div>
                ))
              ) : (
                <p className="text-[13px] italic text-muted">-</p>
              )}
            </div>
          </ReportCard>

          {/* Points to Note / Gaps */}
          <ReportCard>
            <div className="flex items-center gap-1.5">
              <Warning size={16} className="text-warning" weight="fill" />
              <Eyebrow>{t('review.jdGaps')}</Eyebrow>
            </div>
            <div className="mt-3 space-y-2">
              {missingCritical.length > 0 || thin.length > 0 || missingNice.length > 0 || (jdMatch.critical_gaps ?? []).length > 0 ? (
                <>
                  {missingCritical.slice(0, 3).map((s) => (
                    <div
                      key={`c-${s.skill_name}`}
                      className="rounded-lg border border-warning/20 bg-warning/5 p-2.5 text-[12.5px]"
                    >
                      <div className="flex items-center justify-between gap-1">
                        <span className="font-medium text-foreground">{s.skill_name}</span>
                        <span className="rounded px-1.5 py-0.5 text-[10.5px] font-medium bg-warning/20 text-warning">
                          {t('cvBriefing.mustHave')}
                        </span>
                      </div>
                    </div>
                  ))}
                  {thin.slice(0, 2).map((s) => (
                    <div
                      key={`t-${s.skill_name}`}
                      className="rounded-lg border border-border bg-surface-raised p-2.5 text-[12.5px]"
                    >
                      <div className="flex items-center justify-between gap-1">
                        <span className="font-medium text-foreground">{s.skill_name}</span>
                        <span className="rounded px-1.5 py-0.5 text-[10.5px] text-muted bg-muted/20">
                          {t('cvBriefing.thinEvidence')}
                        </span>
                      </div>
                    </div>
                  ))}
                  {(jdMatch.critical_gaps ?? []).slice(0, 2).map((gap) => (
                    <div
                      key={gap}
                      className="rounded-lg border border-warning/20 bg-warning/5 p-2.5 text-[12.5px] text-foreground"
                    >
                      {gap}
                    </div>
                  ))}
                </>
              ) : (
                <p className="text-[13px] italic text-muted">{t('cvBriefing.noGaps')}</p>
              )}
            </div>
          </ReportCard>
        </div>

        {/* Interview Probes / Suggested Questions */}
        {probes.length > 0 && (
          <ReportCard>
            <div className="flex items-center gap-1.5">
              <MagnifyingGlass size={16} className="text-accent" />
              <Eyebrow>{t('review.interviewProbes')}</Eyebrow>
            </div>
            <p className="mt-1 text-[11.5px] text-muted">{t('cvBriefing.probesHint')}</p>
            <div className="mt-3 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              {probes.map((p) => (
                <div
                  key={`${p.priority}-${p.title}`}
                  className="rounded-lg border border-border bg-surface-raised p-3 text-[12.5px]"
                >
                  <p className="font-medium text-foreground">{p.title}</p>
                  {p.description && (
                    <p className="mt-1 text-[11.5px] text-muted">{p.description}</p>
                  )}
                </div>
              ))}
            </div>
          </ReportCard>
        )}

        {/* Bottom CTA bar */}
        <div className="flex items-center justify-between rounded-xl border border-accent/20 bg-accent/5 p-4">
          <div className="flex items-center gap-2.5">
            <FileText size={20} className="text-accent" />
            <div>
              <p className="text-[13px] font-medium text-foreground">
                {t('review.cvProfile')}
              </p>
              <p className="text-[11.5px] text-muted">
                {t('cvBriefing.eyebrow')}
              </p>
            </div>
          </div>
          <FullAnalysisLink t={t} cvDocumentId={cvDocumentId} />
        </div>
      </div>
    );
  }

  // --- Fallback if only legacy cvAnalysis is present ---
  const jobMatch = cvAnalysis?.job_match_report;
  const recommendation = String(briefing?.hire_recommendation ?? '');

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-baseline justify-between gap-3 border-b border-border pb-4">
        <div>
          <SectionTitle>{t('review.cvProfile')}</SectionTitle>
          <p className="mt-1 text-[12.5px] text-muted">
            {cvFilename ? `${cvFilename} · ` : ''}
            {t('review.cvProfile')}
          </p>
        </div>
        <FullAnalysisLink t={t} cvDocumentId={cvDocumentId} />
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <ReportCard>
          <Eyebrow>{t('review.jdMatch')}</Eyebrow>
          {jobMatch ? (
            <>
              <p className="font-report-mono mt-2 text-[22px] font-semibold tabular-nums text-foreground">
                {Math.round(jobMatch.overall_job_match_score)}%
              </p>
              <div className="mt-2">
                <ScoreBar
                  value={jobMatch.overall_job_match_score}
                  max={100}
                  tone={scoreTone(jobMatch.overall_job_match_score / 10)}
                />
              </div>
            </>
          ) : (
            <p className="mt-2 text-[13px] italic text-muted">{t('review.noJdAttached')}</p>
          )}
        </ReportCard>

        <ReportCard>
          <Eyebrow>{t('review.cvDecision')}</Eyebrow>
          <p className="mt-2 text-[13px] font-medium capitalize text-foreground">
            {recommendation || '-'}
          </p>
        </ReportCard>
      </div>

      <div className="flex items-center justify-between rounded-xl border border-border bg-surface p-4">
        <span className="text-[13px] text-muted">{t('review.viewFullCvAnalysis')}</span>
        <FullAnalysisLink t={t} cvDocumentId={cvDocumentId} />
      </div>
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
      className="inline-flex items-center gap-1.5 rounded-md bg-accent px-3 py-1.5 text-[12px] font-medium text-accent-foreground shadow-sm transition-colors hover:bg-accent/90"
    >
      {t('review.viewFullCvAnalysis')}
      <ArrowSquareOut size={14} aria-hidden />
    </Link>
  );
}
