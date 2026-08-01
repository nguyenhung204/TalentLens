'use client';

import { useParams, useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { useCvAnalysisStore } from '@/stores/cv-analysis-store';
import { useI18n } from '@/lib/i18n';
import type { JobMatchReport, SkillsAnalysis } from '@/types/cv-analysis';
import { resolveHrBriefing } from '@/lib/hr-briefing';
import {
  ArrowLeft,
  CheckCircle,
  FileText,
  Lightbulb,
  Spinner,
  Star,
  Target,
  Warning,
  XCircle,
} from '@phosphor-icons/react';
import { motion } from 'motion/react';
import { JdMatchPanel } from '@/components/jd-match-panel';

function fitLevel(score: number): { label: string; className: string } {
  if (score >= 80) {
    return {
      label: 'Strong fit',
      className:
        'bg-success/10 text-success border-success/20',
    };
  }
  if (score >= 60) {
    return {
      label: 'Moderate fit',
      className: 'bg-warning/10 text-warning border-warning/20',
    };
  }
  return {
    label: 'Weak fit',
    className: 'bg-destructive/10 text-destructive border-destructive/20',
  };
}

function severityLabel(s: string): string {
  const map: Record<string, string> = {
    critical: 'Critical',
    major: 'Major',
    minor: 'Minor',
  };
  return map[s] || s;
}

function severityColor(s: string): string {
  const map: Record<string, string> = {
    critical:
      'bg-destructive/10 border-destructive/20 text-destructive',
    major: 'bg-warning/10 border-warning/20 text-warning',
    minor: 'bg-surface-raised border-border text-muted',
  };
  return map[s] || 'bg-surface-raised border-border text-muted';
}

function AnalysisStep({
  label,
  done,
  active,
}: {
  label: string;
  done?: boolean;
  active?: boolean;
}) {
  return (
    <div className="flex items-center gap-3">
      {done ? (
        <CheckCircle size={18} className="text-success" weight="fill" />
      ) : active ? (
        <Spinner size={16} className="animate-spin text-accent" />
      ) : (
        <span className="h-4 w-4 rounded-full border border-border" />
      )}
      <span
        className={`text-sm ${done || active ? 'text-foreground' : 'text-muted'}`}
      >
        {label}
      </span>
    </div>
  );
}

export default function CvAnalysisPage() {
  const params = useParams();
  const router = useRouter();
  const id = params.id as string;
  const { analysisResult, isLoading, error, fetchAnalysis } =
    useCvAnalysisStore();
  const { locale, t } = useI18n();
  const [activeSection, setActiveSection] = useState('decision');
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    if (id) fetchAnalysis(id, locale);
  }, [id, fetchAnalysis, locale]);

  useEffect(() => {
    if (error && error.includes('not been performed') && id) {
      pollRef.current = setInterval(() => fetchAnalysis(id, locale), 3000);
    }
    return () => {
      if (pollRef.current) clearInterval(pollRef.current);
    };
  }, [error, id, fetchAnalysis, locale]);

  useEffect(() => {
    if (analysisResult && pollRef.current) {
      clearInterval(pollRef.current);
      pollRef.current = null;
    }
  }, [analysisResult]);

  useEffect(() => {
    if (!analysisResult) return;
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) setActiveSection(entry.target.id);
        }
      },
      { rootMargin: '-20% 0px -60% 0px' },
    );
    const ids = [
      'decision',
      'insights',
      'seniority',
      'layout',
      'strengths-risks',
      'probes',
      'skills',
      'jd-match',
    ];
    ids.forEach((sid) => {
      const el = document.getElementById(sid);
      if (el) observer.observe(el);
    });
    return () => observer.disconnect();
  }, [analysisResult]);

  if (
    (isLoading && !analysisResult) ||
    (error && error.includes('not been performed'))
  ) {
    return (
      <div className="mx-auto max-w-xl px-4 py-16">
        <div className="space-y-6 rounded-lg border border-border bg-surface p-8">
          <div className="flex items-center gap-3">
            <Spinner size={22} className="animate-spin text-accent" />
            <div>
              <h2 className="text-lg font-semibold text-foreground">
                Analyzing CV
              </h2>
              <p className="text-xs text-muted">
                Extracting role fit and concise insights
              </p>
            </div>
          </div>
          <div className="space-y-3">
            <AnalysisStep label="Reading CV content" done />
            <AnalysisStep label="Assessing position fit" active />
            <AnalysisStep label="Drafting short insights" />
          </div>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="mx-auto max-w-2xl px-4 py-20">
        <div
          role="alert"
          className="space-y-3 rounded-lg border border-destructive/20 bg-destructive/5 p-6"
        >
          <div className="flex items-center gap-2">
            <XCircle size={18} className="text-destructive" weight="fill" />
            <span className="text-sm font-medium text-destructive">{error}</span>
          </div>
          <button
            type="button"
            onClick={() => router.back()}
            className="text-sm text-accent hover:underline"
          >
            &larr; {t('common.back')}
          </button>
        </div>
      </div>
    );
  }

  if (!analysisResult) return null;

  const r = analysisResult;
  const briefing = resolveHrBriefing(r);
  const hasSkills = !!r.skills_analysis;
  const hasJobMatch = !!r.job_match_report;
  const hasRisks =
    (briefing.risk_flags?.length ?? 0) > 0 ||
    (briefing.jd_weaknesses?.length ?? 0) > 0 ||
    (briefing.top_strengths?.length ?? 0) > 0 ||
    (briefing.jd_gaps?.length ?? 0) > 0;

  const navSections = [
    { id: 'decision', label: t('cvAnalysis.decision') },
    { id: 'insights', label: t('cvAnalysis.insights') },
    ...(briefing.seniority_fit || briefing.experience_fit || hasJobMatch
      ? [{ id: 'seniority', label: t('cvAnalysis.seniority') }]
      : []),
    ...(briefing.layout
      ? [{ id: 'layout', label: t('cvAnalysis.layout') }]
      : []),
    { id: 'strengths-risks', label: t('cvAnalysis.risks') },
    { id: 'probes', label: t('cvAnalysis.probes') },
    ...(hasSkills ? [{ id: 'skills', label: t('cvAnalysis.skills') }] : []),
    { id: 'jd-match', label: t('cvAnalysis.jdCompare') },
  ];

  const rec = briefing.hire_recommendation ?? null;
  const recLabel = rec
    ? t(`cvAnalysis.rec.${rec}` as 'cvAnalysis.rec.interview')
    : null;
  const recClass =
    rec === 'advance'
      ? 'bg-success/10 text-success border-success/20'
      : rec === 'reject'
        ? 'bg-destructive/10 text-destructive border-destructive/20'
        : rec === 'hold'
          ? 'bg-warning/10 text-warning border-warning/20'
          : 'bg-accent/10 text-accent border-accent/20';

  return (
    <div className="mx-auto max-w-5xl pb-20">
      <div className="mb-6 space-y-3">
        <button
          type="button"
          onClick={() => router.back()}
          className="inline-flex items-center gap-1.5 text-[13px] text-accent hover:underline"
        >
          <ArrowLeft size={14} weight="bold" /> {t('common.back')}
        </button>
        <div>
          <h1 className="text-lg font-semibold text-foreground">
            {t('cvAnalysis.title')}
          </h1>
          <p className="mt-1 text-sm text-muted">
            {t('cvAnalysis.subtitle')}
          </p>
        </div>
      </div>

      <div className="flex flex-col gap-6 lg:flex-row">
        <aside className="lg:w-44 lg:shrink-0">
          <nav className="flex gap-1 overflow-x-auto pb-1 lg:sticky lg:top-20 lg:flex-col lg:space-y-0.5 lg:overflow-visible lg:pb-0">
            {navSections.map(({ id: sid, label }) => (
              <a
                key={sid}
                href={`#${sid}`}
                className={`shrink-0 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                  activeSection === sid
                    ? 'bg-accent/8 text-accent'
                    : 'text-muted hover:bg-foreground/4 hover:text-foreground'
                }`}
              >
                {label}
              </a>
            ))}
          </nav>
        </aside>

        <main className="min-w-0 flex-1 space-y-8">
          <motion.section
            id="decision"
            className="scroll-mt-20 space-y-4"
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.2 }}
          >
            <h2 className="flex items-center gap-2 text-sm font-medium uppercase tracking-wide text-muted">
              <Lightbulb size={16} className="text-accent" />
              {t('cvAnalysis.decision')}
            </h2>
            <div className="rounded-lg border border-border bg-surface p-5 space-y-3">
              <div className="flex flex-wrap items-center gap-3">
                {recLabel && (
                  <span
                    className={`rounded-full border px-2.5 py-1 text-xs font-medium capitalize ${recClass}`}
                  >
                    {recLabel}
                  </span>
                )}
                {briefing.fit_score != null && (
                  <span className="text-sm text-muted">
                    {t('cvAnalysis.fitScore')}:{' '}
                    <span className="font-medium text-foreground tabular-nums">
                      {briefing.fit_score}
                    </span>
                  </span>
                )}
              </div>
              <p className="text-sm leading-relaxed text-foreground">
                {briefing.recommendation_rationale}
              </p>
            </div>
          </motion.section>

          <motion.section
            id="insights"
            className="scroll-mt-20 space-y-4"
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.2 }}
          >
            <h2 className="flex items-center gap-2 text-sm font-medium uppercase tracking-wide text-muted">
              <Lightbulb size={16} className="text-accent" />
              {t('cvAnalysis.insights')}
            </h2>
            <div className="space-y-3 rounded-lg border border-border bg-surface p-5">
              {briefing.recommendation_rationale ? (
                <p className="text-sm leading-relaxed text-foreground">
                  {briefing.recommendation_rationale}
                </p>
              ) : null}
              {(briefing.interview_probes?.length ?? 0) > 0 ? (
                <ul className="space-y-2 text-sm text-foreground">
                  {briefing.interview_probes.slice(0, 5).map((p, i) => (
                    <li key={i} className="flex gap-2">
                      <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-accent" />
                      <span>
                        <span className="font-medium">{p.question}</span>
                        {p.why ? (
                          <span className="text-muted"> — {p.why}</span>
                        ) : null}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : null}
              {(briefing.risk_flags?.length ?? 0) > 0 ? (
                <ul className="space-y-2 text-sm text-foreground">
                  {briefing.risk_flags.slice(0, 4).map((f, i) => (
                    <li key={`insight-risk-${i}`} className="flex gap-2">
                      <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-warning" />
                      <span>
                        <span className="font-medium capitalize">
                          {f.severity}
                        </span>
                        {' — '}
                        {f.description}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : null}
              {!briefing.recommendation_rationale &&
                !(briefing.interview_probes?.length ?? 0) &&
                !(briefing.risk_flags?.length ?? 0) && (
                  <p className="text-sm text-muted">{t('cvAnalysis.noIssues')}</p>
                )}
            </div>
          </motion.section>

          {(briefing.seniority_fit || briefing.experience_fit || hasJobMatch) && (
            <motion.section
              id="seniority"
              className="scroll-mt-20 space-y-3"
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.2 }}
            >
              <h2 className="flex items-center gap-2 text-sm font-medium uppercase tracking-wide text-muted">
                <Target size={16} className="text-accent" />
                {t('cvAnalysis.seniority')}
              </h2>
              {briefing.seniority_fit && (
                <div className="rounded-lg border border-border bg-surface p-5 space-y-2 text-sm">
                  <p>
                    <span className="text-muted">Detected: </span>
                    {briefing.seniority_fit.detected}
                  </p>
                  <p>
                    <span className="text-muted">Gap: </span>
                    {briefing.seniority_fit.gap}
                  </p>
                </div>
              )}
              {briefing.experience_fit && (
                <div className="rounded-lg border border-border bg-surface p-5 space-y-2 text-sm">
                  <p className="font-medium text-foreground">
                    {t('cvAnalysis.experienceFit')}
                  </p>
                  <p>
                    <span className="text-muted">{t('cvAnalysis.cvYears')}: </span>
                    {briefing.experience_fit.cv_years ?? '—'}
                  </p>
                  <p>
                    <span className="text-muted">{t('cvAnalysis.jdYears')}: </span>
                    {briefing.experience_fit.jd_required_years ?? '—'}
                  </p>
                  <p>
                    <span className="text-muted">{t('cvAnalysis.assessment')}: </span>
                    {briefing.experience_fit.assessment}
                    {briefing.experience_fit.gap_years != null
                      ? ` (${briefing.experience_fit.gap_years > 0 ? '+' : ''}${briefing.experience_fit.gap_years}y)`
                      : ''}
                  </p>
                </div>
              )}
              {hasJobMatch && <JobFitCard report={r.job_match_report!} />}
            </motion.section>
          )}

          {briefing.layout && (
            <motion.section
              id="layout"
              className="scroll-mt-20 space-y-3"
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.2 }}
            >
              <h2 className="flex items-center gap-2 text-sm font-medium uppercase tracking-wide text-muted">
                <FileText size={16} className="text-accent" />
                {t('cvAnalysis.layout')}
              </h2>
              <div className="rounded-lg border border-border bg-surface p-5 space-y-2 text-sm">
                <p>
                  <span className="text-muted">{t('cvAnalysis.quality')}: </span>
                  {briefing.layout.quality_rating}
                </p>
                {briefing.layout.commentary ? (
                  <p className="leading-relaxed text-foreground">
                    {briefing.layout.commentary}
                  </p>
                ) : null}
                {(briefing.layout.missing_sections?.length ?? 0) > 0 && (
                  <p>
                    <span className="text-muted">{t('cvAnalysis.missingSections')}: </span>
                    {briefing.layout.missing_sections.join(', ')}
                  </p>
                )}
              </div>
            </motion.section>
          )}

          <motion.section
            id="strengths-risks"
            className="scroll-mt-20 space-y-4"
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.2 }}
          >
            <h2 className="flex items-center gap-2 text-sm font-medium uppercase tracking-wide text-muted">
              <Warning size={16} className="text-accent" />
              {t('cvAnalysis.strengths')} / {t('cvAnalysis.risks')}
            </h2>
            {briefing.top_strengths?.length ? (
              <InsightList
                title={t('cvAnalysis.strengths')}
                items={briefing.top_strengths.map((s) => ({
                  body: s.claim,
                  quote: s.evidence || undefined,
                }))}
              />
            ) : null}
            {briefing.risk_flags?.length ? (
              <InsightList
                title={t('cvAnalysis.risks')}
                items={briefing.risk_flags.map((f) => ({
                  body: f.description,
                  meta: severityLabel(f.severity),
                  metaClass: severityColor(f.severity),
                  quote: f.evidence || undefined,
                }))}
              />
            ) : null}
            {(briefing.jd_weaknesses?.length ?? 0) > 0 && (
              <InsightList
                title={t('cvAnalysis.jdWeaknesses')}
                items={briefing.jd_weaknesses.map((w) => ({
                  body: w.description,
                  meta: `${w.category} · ${severityLabel(w.severity)}`,
                  metaClass: severityColor(w.severity),
                  quote: w.jd_requirement || w.cv_evidence || undefined,
                }))}
              />
            )}
            {(briefing.jd_gaps?.length ?? 0) > 0 && (
              <InsightList
                title={t('cvAnalysis.jdGaps')}
                items={briefing.jd_gaps.map((g) => ({
                  body: g.requirement,
                  meta: g.importance,
                  quote: g.evidence_sought || undefined,
                }))}
              />
            )}
            {!hasRisks && (
              <p className="rounded-lg border border-border bg-surface p-4 text-sm text-muted">
                {t('cvAnalysis.noIssues')}
              </p>
            )}
          </motion.section>

          <motion.section
            id="probes"
            className="scroll-mt-20 space-y-3"
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.2 }}
          >
            <h2 className="flex items-center gap-2 text-sm font-medium uppercase tracking-wide text-muted">
              <Lightbulb size={16} className="text-accent" />
              {t('cvAnalysis.probes')}
            </h2>
            {(briefing.interview_probes?.length ?? 0) > 0 ? (
              <InsightList
                title={t('cvAnalysis.probes')}
                items={briefing.interview_probes.map((p) => ({
                  body: p.question,
                  meta: p.difficulty,
                  quote: p.why || undefined,
                }))}
              />
            ) : (
              <p className="rounded-lg border border-border bg-surface p-4 text-sm text-muted">
                {t('cvAnalysis.noIssues')}
              </p>
            )}
          </motion.section>

          {hasSkills && (
            <motion.section
              id="skills"
              className="scroll-mt-20 space-y-3"
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.2 }}
            >
              <h2 className="flex items-center gap-2 text-sm font-medium uppercase tracking-wide text-muted">
                <Star size={16} className="text-accent" />
                {t('cvAnalysis.skills')}
              </h2>
              <SkillsInsight skills={r.skills_analysis!} />
            </motion.section>
          )}

          <motion.section
            id="jd-match"
            className="scroll-mt-20 space-y-3"
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.2 }}
          >
            <div>
              <h2 className="flex items-center gap-2 text-sm font-medium uppercase tracking-wide text-muted">
                <Target size={16} className="text-accent" />
                {t('cvAnalysis.jdCompare')}
              </h2>
              <p className="mt-1 text-sm text-muted">
                Paste a job description to compare CV fit (skills, responsibilities, years of experience).
              </p>
            </div>
            <JdMatchPanel fileId={id} />
          </motion.section>
        </main>
      </div>
    </div>
  );
}

function InsightList({
  title,
  items,
}: {
  title: string;
  items: Array<{
    body: string;
    meta?: string;
    metaClass?: string;
    quote?: string;
  }>;
}) {
  return (
    <div className="space-y-2">
      <h3 className="text-xs font-medium uppercase tracking-wide text-muted">
        {title}
      </h3>
      <div className="space-y-2">
        {items.map((item, idx) => (
          <div
            key={idx}
            className="rounded-lg border border-border bg-surface p-4 space-y-2"
          >
            <div className="flex items-start justify-between gap-3">
              <p className="min-w-0 flex-1 text-sm leading-relaxed text-foreground">
                {item.body}
              </p>
              {item.meta && (
                <span
                  className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-medium ${
                    item.metaClass ??
                    'border-border bg-surface-raised text-muted'
                  }`}
                >
                  {item.meta}
                </span>
              )}
            </div>
            {item.quote && (
              <blockquote className="border-l-2 border-accent/30 py-0.5 pl-3">
                <p className="text-xs italic text-muted">
                  &ldquo;{item.quote}&rdquo;
                </p>
              </blockquote>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

function SkillsInsight({ skills }: { skills: SkillsAnalysis }) {
  const groups = [
    {
      label: 'Well evidenced',
      items: skills.well_evidenced,
      cls: 'border-success/20 bg-success/10 text-success',
    },
    {
      label: 'Implicit',
      items: skills.implicit,
      cls: 'border-border bg-surface-raised text-foreground',
    },
    {
      label: 'Unsupported',
      items: skills.unsupported,
      cls: 'border-destructive/20 bg-destructive/10 text-destructive',
    },
  ];

  const total =
    skills.well_evidenced.length +
    skills.implicit.length +
    skills.unsupported.length;
  if (total === 0) return null;

  return (
    <div className="space-y-4 rounded-lg border border-border bg-surface p-5">
      {groups.map(({ label, items, cls }) =>
        items.length > 0 ? (
          <div key={label} className="space-y-2">
            <h4 className="text-[11px] font-medium uppercase tracking-wide text-muted">
              {label}
            </h4>
            <div className="flex flex-wrap gap-1.5">
              {items.map((s) => (
                <span
                  key={s.skill_name}
                  className={`inline-flex items-center rounded-full border px-2.5 py-1 text-xs font-medium ${cls}`}
                >
                  {s.skill_name}
                </span>
              ))}
            </div>
          </div>
        ) : null,
      )}
    </div>
  );
}

function JobFitCard({ report }: { report: JobMatchReport }) {
  const level = fitLevel(report.overall_job_match_score);
  const gaps = (report.missing_requirements ?? []).slice(0, 4);

  return (
    <div className="space-y-3 rounded-lg border border-border bg-surface p-5">
      <div className="flex flex-wrap items-center gap-3">
        <span
          className={`rounded-full border px-2.5 py-1 text-xs font-medium ${level.className}`}
        >
          {level.label}
        </span>
        <p className="text-sm text-muted">
          Fit against the job description attached to this analysis.
        </p>
      </div>
      {gaps.length > 0 && (
        <div className="space-y-1.5">
          <p className="text-[11px] font-medium uppercase tracking-wide text-muted">
            Missing requirements
          </p>
          <ul className="space-y-1">
            {gaps.map((gap, i) => (
              <li
                key={i}
                className="flex items-start gap-2 text-sm text-foreground"
              >
                <Warning
                  size={14}
                  className="mt-0.5 shrink-0 text-warning"
                />
                <span className="min-w-0 break-words">{gap.requirement}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
