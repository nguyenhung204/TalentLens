'use client';

import { useParams, useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { useCvAnalysisStore } from '@/stores/cv-analysis-store';
import { useI18n } from '@/lib/i18n';
import type {
  ATSCompatibility,
  CompetencyProfile,
  CvCompletenessReport,
  DomainProficiency,
  ImprovementSuggestion,
  JobMatchReport,
  LayoutEvaluation,
  QuantifiableAchievementResult,
  SkillsAnalysis,
  WeaknessItem,
} from '@/types/cv-analysis';
import {
  ArrowLeft,
  ArrowRight,
  Certificate,
  CheckCircle,
  Clock,
  Eye,
  Lightbulb,
  ListChecks,
  Microphone,
  ShieldCheck,
  Spinner,
  Star,
  Target,
  TrendUp,
  Trophy,
  Warning,
  XCircle,
} from '@phosphor-icons/react';
import { motion, AnimatePresence } from 'motion/react';
import { JdMatchPanel } from '@/components/jd-match-panel';

// ─── HELPERS ─────────────────────────────────────────────────────

function scoreColorClass(score: number): string {
  if (score >= 80) return 'text-green-600 dark:text-green-400';
  if (score >= 60) return 'text-yellow-600 dark:text-yellow-400';
  if (score >= 40) return 'text-orange-600 dark:text-orange-400';
  return 'text-red-600 dark:text-red-400';
}

function barBgClass(score: number): string {
  if (score >= 80) return 'bg-green-500';
  if (score >= 60) return 'bg-yellow-500';
  if (score >= 40) return 'bg-orange-500';
  return 'bg-red-500';
}

function translateRating(rating: string): string {
  const map: Record<string, string> = { excellent: 'Excellent', good: 'Good', fair: 'Fair', poor: 'Poor' };
  return map[rating] || rating;
}

function severityLabel(s: string): string {
  const map: Record<string, string> = { critical: 'Critical', major: 'Major', minor: 'Minor' };
  return map[s] || s;
}

function severityColor(s: string): string {
  const map: Record<string, string> = {
    critical: 'bg-red-50 border-red-200 text-red-700 dark:bg-red-500/10 dark:border-red-500/30 dark:text-red-400',
    major: 'bg-orange-50 border-orange-200 text-orange-700 dark:bg-orange-500/10 dark:border-orange-500/30 dark:text-orange-400',
    minor: 'bg-yellow-50 border-yellow-200 text-yellow-700 dark:bg-yellow-500/10 dark:border-yellow-500/30 dark:text-yellow-400',
  };
  return map[s] || 'bg-neutral-100 border-neutral-200 text-neutral-600';
}

function proficiencyLabel(l: string): string {
  const map: Record<string, string> = { beginner: 'Beginner', intermediate: 'Intermediate', advanced: 'Advanced', expert: 'Expert' };
  return map[l] || l;
}

// ─── SHARED UI ───────────────────────────────────────────────────

function SectionTitle({ icon, title }: { icon: React.ReactNode; title: string }) {
  return (
    <h2 className="flex items-center gap-2 text-base font-semibold text-foreground">
      {icon}
      {title}
    </h2>
  );
}

function CircularProgress({ value, size, strokeWidth, label }: { value: number; size: number; strokeWidth: number; label: string }) {
  const radius = (size - strokeWidth) / 2;
  const circumference = 2 * Math.PI * radius;
  const pct = Math.min(Math.max(value, 0), 100);
  const offset = circumference - (pct / 100) * circumference;
  const color = pct >= 80 ? '#22c55e' : pct >= 60 ? '#eab308' : pct >= 40 ? '#f97316' : '#ef4444';

  return (
    <div className="relative inline-flex items-center justify-center">
      <svg width={size} height={size} className="-rotate-90">
        <circle cx={size / 2} cy={size / 2} r={radius} fill="none" stroke="currentColor" strokeWidth={strokeWidth} className="text-foreground/8" />
        <circle cx={size / 2} cy={size / 2} r={radius} fill="none" stroke={color} strokeWidth={strokeWidth} strokeDasharray={circumference} strokeDashoffset={offset} strokeLinecap="round" className="transition-all duration-700" />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">
        <span className="text-2xl font-bold text-foreground tabular-nums">{Math.round(pct)}</span>
        <span className="text-[10px] text-muted uppercase tracking-wide">{label}</span>
      </div>
    </div>
  );
}

// ─── MAIN PAGE COMPONENT ─────────────────────────────────────────

function AnalysisStep({ label, done, active }: { label: string; done?: boolean; active?: boolean }) {
  return (
    <div className="flex items-center gap-3">
      {done ? (
        <CheckCircle size={18} className="text-success" weight="fill" />
      ) : active ? (
        <Spinner size={16} className="animate-spin text-accent" />
      ) : (
        <span className="h-4 w-4 rounded-full border border-border" />
      )}
      <span className={`text-sm ${done ? 'text-foreground' : active ? 'text-foreground' : 'text-muted'}`}>{label}</span>
    </div>
  );
}

export default function CvAnalysisPage() {
  const params = useParams();
  const router = useRouter();
  const id = params.id as string;
  const { analysisResult, isLoading, error, fetchAnalysis } = useCvAnalysisStore();
  const { locale } = useI18n();
  const [activeSection, setActiveSection] = useState('overview');
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // Fetch on mount
  useEffect(() => {
    if (id) fetchAnalysis(id, locale);
  }, [id, fetchAnalysis, locale]);

  // Poll if analysis not ready yet (every 3s)
  useEffect(() => {
    if (error && error.includes('not been performed') && id) {
      pollRef.current = setInterval(() => fetchAnalysis(id, locale), 3000);
    }
    return () => { if (pollRef.current) clearInterval(pollRef.current); };
  }, [error, id, fetchAnalysis, locale]);

  // Stop polling when result arrives
  useEffect(() => {
    if (analysisResult && pollRef.current) {
      clearInterval(pollRef.current);
      pollRef.current = null;
    }
  }, [analysisResult]);

  // Intersection observer for sidebar tracking
  useEffect(() => {
    if (!analysisResult) return;
    const observer = new IntersectionObserver(
      (entries) => { for (const entry of entries) { if (entry.isIntersecting) setActiveSection(entry.target.id); } },
      { rootMargin: '-20% 0px -60% 0px' }
    );
    const ids = ['overview', 'ats-detail', 'layout', 'completeness', 'weaknesses', 'suggestions', 'skills', 'quantifiable', 'competency', 'job-match', 'jd-match'];
    ids.forEach((sid) => { const el = document.getElementById(sid); if (el) observer.observe(el); });
    return () => observer.disconnect();
  }, [analysisResult]);

  // ─── LOADING / POLLING STATE ────────────────────────────────────
  if ((isLoading && !analysisResult) || (error && error.includes('not been performed'))) {
    return (
      <div className="mx-auto max-w-xl px-4 py-16">
        <div className="rounded-lg border border-border bg-surface p-8 space-y-6">
          <div className="flex items-center gap-3">
            <div className="relative h-10 w-10 flex items-center justify-center">
              <span className="absolute inset-0 rounded-full border-2 border-accent/20 animate-ping" />
              <Spinner size={22} className="animate-spin text-accent relative" />
            </div>
            <div>
              <h2 className="text-lg font-semibold text-foreground">Analyzing CV</h2>
              <p className="text-xs text-muted">This typically takes 10–15 seconds</p>
            </div>
          </div>

          {/* Step indicators */}
          <div className="space-y-3">
            <AnalysisStep label="Extracting content" done />
            <AnalysisStep label="Evaluating structure & ATS compatibility" active />
            <AnalysisStep label="Cross-referencing skills" />
            <AnalysisStep label="Generating recommendations" />
          </div>

          <div className="h-1 w-full rounded-full bg-surface-raised overflow-hidden">
            <div className="h-full w-3/5 rounded-full bg-accent/60 animate-pulse" />
          </div>
        </div>
      </div>
    );
  }

  // ─── ERROR STATE ────────────────────────────────────────────────
  if (error) {
    return (
      <div className="mx-auto max-w-2xl px-4 py-20">
        <div role="alert" className="rounded-lg border border-destructive/20 bg-destructive/5 p-6 space-y-3">
          <div className="flex items-center gap-2">
            <XCircle size={18} className="text-destructive" weight="fill" />
            <span className="text-sm font-medium text-destructive">{error}</span>
          </div>
          <button onClick={() => router.push('/cv')} className="text-sm text-accent hover:underline">← Back to CV list</button>
        </div>
      </div>
    );
  }

  if (!analysisResult) return null;

  const r = analysisResult;
  const hasJobMatch = !!r.job_match_report;
  const hasCompetency = !!r.competency_profile && !r.competency_profile.insufficient_evidence;

  const navSections = [
    { id: 'overview', label: 'Overview' },
    { id: 'ats-detail', label: 'ATS Score' },
    { id: 'layout', label: 'Layout' },
    { id: 'completeness', label: 'Completeness' },
    { id: 'weaknesses', label: 'Weaknesses' },
    { id: 'suggestions', label: 'Suggestions' },
    { id: 'skills', label: 'Skills' },
    { id: 'quantifiable', label: 'Achievements' },
    ...(hasCompetency ? [{ id: 'competency', label: 'Competency' }] : []),
    ...(hasJobMatch ? [{ id: 'job-match', label: 'Job Match' }] : []),
    { id: 'jd-match', label: 'JD Match' },
  ];

  return (
    <div className="mx-auto max-w-[1100px] px-4 pb-20">
      {/* Header with navigation flow */}
      <div className="mb-6 space-y-3 pt-2">
        <a href="/cv" className="inline-flex items-center gap-1.5 text-[13px] text-accent hover:underline">
          <ArrowLeft size={14} weight="bold" /> Back
        </a>
        <div className="flex items-end justify-between gap-4 flex-wrap">
          <h1 className="text-lg font-semibold text-foreground">CV Analysis Results</h1>
          <div className="flex items-center gap-3">
            {r.analysis_duration_ms > 0 && (
              <span className="flex items-center gap-1 text-xs text-muted">
                <Clock size={12} /> {(r.analysis_duration_ms / 1000).toFixed(1)}s
              </span>
            )}
            {r.analysis_confidence > 0 && (
              <span className="flex items-center gap-1 text-xs text-muted">
                <ShieldCheck size={12} /> {Math.round(r.analysis_confidence * 100)}%
              </span>
            )}
          </div>
        </div>
      </div>

      {/* CTA: Proceed to interview */}
      <motion.div
        initial={{ opacity: 0, y: -10 }}
        animate={{ opacity: 1, y: 0 }}
        className="mb-6 rounded-lg border border-accent/20 bg-accent-subtle p-4 flex items-center justify-between gap-4"
      >
          <div>
            <p className="text-sm font-medium text-foreground">Ready to interview?</p>
            <p className="text-xs text-muted">Start an AI-powered interview session based on your CV analysis.</p>
          </div>
          <button
            onClick={() => router.push('/interview/setup')}
            className="inline-flex items-center gap-1.5 rounded-md bg-accent px-4 py-2 text-sm font-medium text-white hover:bg-accent-hover transition-colors shrink-0"
          >
            <Microphone size={16} weight="fill" />
            Start Interview
            <ArrowRight size={14} />
          </button>
        </motion.div>

      {/* Layout: sidebar + content */}
      <div className="flex gap-6">
        {/* Sticky sidebar nav */}
        <aside className="hidden lg:block w-44 shrink-0">
          <nav className="sticky top-20 space-y-0.5">
            {navSections.map(({ id: sid, label }) => (
              <a
                key={sid}
                href={`#${sid}`}
                className={`block rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                  activeSection === sid ? 'bg-accent/8 text-accent' : 'text-muted hover:text-foreground hover:bg-foreground/4'
                }`}
              >
                {label}
              </a>
            ))}
          </nav>
        </aside>

        {/* Content sections — animated in as they stream */}
        <main className="flex-1 min-w-0 space-y-8">
          <AnimatePresence mode="popLayout">
            {r.ats_compatibility && (
              <SectionWrapper key="overview" id="overview">
                <OverviewSection ats={r.ats_compatibility} layout={r.layout_evaluation} confidence={r.analysis_confidence} completeness={r.cv_completeness} />
              </SectionWrapper>
            )}
            {r.ats_compatibility && (
              <SectionWrapper key="ats-detail" id="ats-detail">
                <ATSDetailSection ats={r.ats_compatibility} />
              </SectionWrapper>
            )}
            {r.layout_evaluation && (
              <SectionWrapper key="layout" id="layout">
                <LayoutSection layout={r.layout_evaluation} />
              </SectionWrapper>
            )}
            {r.cv_completeness && (
              <SectionWrapper key="completeness" id="completeness">
                <CompletenessSection completeness={r.cv_completeness} />
              </SectionWrapper>
            )}
            {r.weakness_report && r.weakness_report.length > 0 && (
              <SectionWrapper key="weaknesses" id="weaknesses">
                <WeaknessSection weaknesses={r.weakness_report} />
              </SectionWrapper>
            )}
            {r.improvement_suggestions && r.improvement_suggestions.length > 0 && (
              <SectionWrapper key="suggestions" id="suggestions">
                <SuggestionSection suggestions={r.improvement_suggestions} />
              </SectionWrapper>
            )}
            {r.skills_analysis && (
              <SectionWrapper key="skills" id="skills">
                <SkillsSection skills={r.skills_analysis} />
              </SectionWrapper>
            )}
            {r.quantifiable_achievement && (
              <SectionWrapper key="quantifiable" id="quantifiable">
                <QuantifiableSection data={r.quantifiable_achievement} />
              </SectionWrapper>
            )}
            {hasCompetency && (
              <SectionWrapper key="competency" id="competency">
                <CompetencySection profile={r.competency_profile} />
              </SectionWrapper>
            )}
            {hasJobMatch && (
              <SectionWrapper key="job-match" id="job-match">
                <JobMatchSection report={r.job_match_report!} />
              </SectionWrapper>
            )}
            {/* JD Match Panel - Always visible for users to analyze against JD */}
            <SectionWrapper key="jd-match" id="jd-match">
              <section className="space-y-3">
                <h2 className="flex items-center gap-2 text-base font-semibold text-foreground">
                  <Target size={18} className="text-accent" />
                  JD Match Analysis
                </h2>
                <p className="text-xs text-muted">Compare your CV against a target role or specific job description.</p>
                <JdMatchPanel fileId={id} />
              </section>
            </SectionWrapper>
          </AnimatePresence>

          {/* Bottom CTA */}
          <div className="border-t border-border pt-8 flex flex-col sm:flex-row items-center justify-between gap-4">
            <p className="text-sm text-muted">Analysis complete. Proceed to interview to assess real competencies.</p>
            <button
              onClick={() => router.push('/interview/setup')}
              className="inline-flex items-center gap-2 rounded-md bg-accent px-4 py-2 text-sm font-medium text-white hover:bg-accent-hover transition-colors"
            >
              <Microphone size={16} weight="fill" />
              Start Interview
            </button>
          </div>
        </main>
      </div>
    </div>
  );
}

// ─── SECTION WRAPPER (animation) ─────────────────────────────────

function SectionWrapper({ children, id }: { children: React.ReactNode; id: string }) {
  return (
    <motion.div id={id} className="scroll-mt-20" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.25 }}>
      {children}
    </motion.div>
  );
}

// ═══════════════════════════════════════════════════════════════════
// SECTION COMPONENTS
// ═══════════════════════════════════════════════════════════════════

function OverviewSection({ ats, layout, confidence, completeness }: { ats: ATSCompatibility; layout?: LayoutEvaluation; confidence: number; completeness?: CvCompletenessReport }) {
  return (
    <section className="rounded-lg border border-border bg-surface p-6">
      <div className="flex flex-col sm:flex-row items-center gap-6">
        <div className="shrink-0">
          <CircularProgress value={ats.overall_score} size={140} strokeWidth={10} label="ATS Score" />
        </div>
        <div className="flex-1 grid grid-cols-2 sm:grid-cols-3 gap-3 w-full">
          {layout && (
            <MetricCard label="Layout" value={translateRating(layout.quality_rating)} />
          )}
          <MetricCard label="Confidence" value={`${Math.round(confidence * 100)}%`} />
          {completeness && (
            <MetricCard label="Completeness" value={completeness.completeness_status === 'complete' ? 'Complete' : 'Incomplete'} />
          )}
        </div>
      </div>
    </section>
  );
}

function MetricCard({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-md border border-border bg-foreground/[0.02] p-3 text-center">
      <div className="text-base font-semibold text-foreground">{value}</div>
      <div className="text-[11px] text-muted uppercase tracking-wide mt-0.5">{label}</div>
    </div>
  );
}

function ATSDetailSection({ ats }: { ats: ATSCompatibility }) {
  const scores = [
    { label: 'Structure', score: ats.structure_score, weight: ats.weights.structure },
    { label: 'Readability', score: ats.readability_score, weight: ats.weights.readability },
    { label: 'Completeness', score: ats.completeness_score, weight: ats.weights.completeness },
    { label: 'Keywords', score: ats.keyword_coverage_score, weight: ats.weights.keyword_coverage },
  ];

  return (
    <section className="space-y-3">
      <SectionTitle icon={<Target size={18} className="text-accent" />} title="ATS Score Breakdown" />
      <div className="rounded-lg border border-border bg-surface p-5 space-y-4">
        {scores.map(({ label, score, weight }) => (
          <div key={label} className="space-y-1.5">
            <div className="flex items-center justify-between text-sm">
              <span className="text-foreground/80">{label} <span className="text-xs text-muted">×{Math.round(weight * 100)}%</span></span>
              <span className={`font-semibold tabular-nums ${scoreColorClass(score)}`}>{score}</span>
            </div>
            <div className="h-2 w-full rounded-full bg-foreground/8">
              <div className={`h-2 rounded-full transition-all duration-700 ${barBgClass(score)}`} style={{ width: `${score}%` }} />
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

function LayoutSection({ layout }: { layout: LayoutEvaluation }) {
  return (
    <section className="space-y-3">
      <SectionTitle icon={<Eye size={18} className="text-indigo-500" />} title="Layout Evaluation" />
      <div className="rounded-lg border border-border bg-surface p-5 space-y-4">
        <div className="flex items-center gap-3">
          <span className={`rounded-md border px-2.5 py-1 text-xs font-semibold ${
            layout.quality_rating === 'excellent' || layout.quality_rating === 'good'
              ? 'bg-green-50 border-green-200 text-green-700 dark:bg-green-500/10 dark:border-green-500/20 dark:text-green-400'
              : 'bg-yellow-50 border-yellow-200 text-yellow-700 dark:bg-yellow-500/10 dark:border-yellow-500/20 dark:text-yellow-400'
          }`}>{translateRating(layout.quality_rating)}</span>
          <p className="text-sm text-muted">{layout.commentary}</p>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          {[
            { label: 'Section Ordering', text: layout.section_ordering_assessment },
            { label: 'Content Density', text: layout.content_density_assessment },
            { label: 'Whitespace', text: layout.whitespace_balance_assessment },
            { label: 'Information Hierarchy', text: layout.information_hierarchy_assessment },
          ].map(({ label, text }) => (
            <div key={label} className="rounded-md border border-border bg-foreground/[0.02] p-3 space-y-1">
              <div className="text-[11px] font-medium text-muted uppercase tracking-wide">{label}</div>
              <p className="text-xs text-foreground/70 leading-relaxed">{text}</p>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

function CompletenessSection({ completeness }: { completeness: CvCompletenessReport }) {
  const items = [
    { key: 'contact_info', label: 'Contact', present: completeness.contact_info },
    { key: 'summary', label: 'Summary', present: completeness.summary },
    { key: 'skills', label: 'Skills', present: completeness.skills },
    { key: 'experience', label: 'Experience', present: completeness.experience },
    { key: 'education', label: 'Education', present: completeness.education },
    { key: 'projects', label: 'Projects', present: completeness.projects },
  ];

  return (
    <section className="space-y-3">
      <SectionTitle icon={<ListChecks size={18} className="text-teal-500" />} title="Completeness" />
      <div className="rounded-lg border border-border bg-surface p-5">
        <div className="grid grid-cols-3 sm:grid-cols-6 gap-2">
          {items.map(({ key, label, present }) => (
            <div key={key} className={`flex flex-col items-center gap-1.5 rounded-md p-2.5 border ${
              present ? 'border-green-200 bg-green-50 dark:border-green-500/20 dark:bg-green-500/5' : 'border-red-200 bg-red-50 dark:border-red-500/20 dark:bg-red-500/5'
            }`}>
              {present ? <CheckCircle size={20} className="text-green-600 dark:text-green-400" weight="fill" /> : <XCircle size={20} className="text-red-600 dark:text-red-400" weight="fill" />}
              <span className="text-[10px] text-center text-muted leading-tight">{label}</span>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

function WeaknessSection({ weaknesses }: { weaknesses: WeaknessItem[] }) {
  const sorted = [...weaknesses].sort((a, b) => {
    const order: Record<string, number> = { critical: 0, major: 1, minor: 2 };
    return (order[a.severity] ?? 2) - (order[b.severity] ?? 2);
  });

  return (
    <section className="space-y-3">
      <SectionTitle icon={<Warning size={18} className="text-red-500" />} title="Weaknesses" />
      <div className="space-y-2">
        {sorted.map((item, idx) => (
          <div key={idx} className="rounded-lg border border-border bg-surface p-4 space-y-2">
            <div className="flex items-start justify-between gap-3">
              <p className="text-sm text-foreground/80 leading-relaxed flex-1">{item.description}</p>
              <span className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-semibold ${severityColor(item.severity)}`}>
                {severityLabel(item.severity)}
              </span>
            </div>
            {item.evidence?.source_text && (
              <blockquote className="border-l-2 border-accent/30 pl-3 py-1">
                <p className="text-xs text-muted italic">&ldquo;{item.evidence.source_text}&rdquo;</p>
              </blockquote>
            )}
          </div>
        ))}
      </div>
    </section>
  );
}

function SuggestionSection({ suggestions }: { suggestions: ImprovementSuggestion[] }) {
  const sorted = [...suggestions].sort((a, b) => a.priority - b.priority);

  return (
    <section className="space-y-3">
      <SectionTitle icon={<Lightbulb size={18} className="text-amber-500" />} title="Improvement Suggestions" />
      <div className="space-y-2">
        {sorted.map((s, idx) => (
          <div key={idx} className="rounded-lg border border-border bg-surface p-4">
            <div className="flex items-start gap-3">
              <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-accent/10 text-[11px] font-bold text-accent">
                {s.priority}
              </span>
              <div className="space-y-1">
                <p className="text-sm font-medium text-foreground/85">{s.issue}</p>
                <p className="text-xs text-muted leading-relaxed">{s.recommendation}</p>
              </div>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

function SkillsSection({ skills }: { skills: SkillsAnalysis }) {
  const total = skills.well_evidenced.length + skills.implicit.length + skills.unsupported.length;
  if (total === 0) return null;

  const groups = [
    { label: 'Well-Evidenced', items: skills.well_evidenced, cls: 'bg-green-50 text-green-700 border-green-200 dark:bg-green-500/10 dark:text-green-400 dark:border-green-500/20' },
    { label: 'Implicit', items: skills.implicit, cls: 'bg-blue-50 text-blue-700 border-blue-200 dark:bg-blue-500/10 dark:text-blue-400 dark:border-blue-500/20' },
    { label: 'Unsupported', items: skills.unsupported, cls: 'bg-red-50 text-red-700 border-red-200 dark:bg-red-500/10 dark:text-red-400 dark:border-red-500/20' },
  ];

  return (
    <section className="space-y-3">
      <SectionTitle icon={<Star size={18} className="text-purple-500" />} title="Skills" />
      <div className="rounded-lg border border-border bg-surface p-5 space-y-4">
        {groups.map(({ label, items, cls }) => items.length > 0 ? (
          <div key={label} className="space-y-2">
            <h4 className="text-[11px] font-medium text-muted uppercase tracking-wide">{label} ({items.length})</h4>
            <div className="flex flex-wrap gap-1.5">
              {items.map((s) => (
                <span key={s.skill_name} className={`inline-flex items-center rounded-full border px-2.5 py-1 text-xs font-medium ${cls}`}>
                  {s.skill_name}
                </span>
              ))}
            </div>
          </div>
        ) : null)}
      </div>
    </section>
  );
}

function QuantifiableSection({ data }: { data: QuantifiableAchievementResult }) {
  if (data.total_entries === 0) return null;
  const pct = Math.round(data.quantifiable_coverage_ratio * 100);

  return (
    <section className="space-y-3">
      <SectionTitle icon={<TrendUp size={18} className="text-orange-500" />} title="Quantifiable Achievements" />
      <div className="rounded-lg border border-border bg-surface p-5">
        <div className="flex items-center gap-6">
          <CircularProgress value={pct} size={80} strokeWidth={6} label="Quantified" />
          <div className="space-y-1">
            <p className="text-sm text-foreground/80">
              <span className="font-semibold">{data.entries_with_quantifiable}</span> / {data.total_entries} entries have metrics
            </p>
            <p className="text-xs text-muted">Recruiters prioritize achievements with concrete numbers</p>
          </div>
        </div>
      </div>
    </section>
  );
}

function CompetencySection({ profile }: { profile: CompetencyProfile }) {
  return (
    <section className="space-y-3">
      <SectionTitle icon={<Certificate size={18} className="text-violet-500" />} title="Competency Profile" />
      <div className="space-y-2">
        {profile.primary_domain && (
          <DomainCard domain={profile.primary_domain} isPrimary />
        )}
        {profile.secondary_domains.length > 0 && (
          <div className="grid gap-2 sm:grid-cols-2">
            {profile.secondary_domains.map((d, i) => <DomainCard key={i} domain={d} />)}
          </div>
        )}
      </div>
    </section>
  );
}

function DomainCard({ domain, isPrimary }: { domain: DomainProficiency; isPrimary?: boolean }) {
  return (
    <div className={`rounded-lg border p-4 space-y-3 ${
      isPrimary ? 'border-accent/20 bg-accent/[0.02]' : 'border-border bg-surface'
    }`}>
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          {isPrimary && <Trophy size={16} className="text-accent" weight="fill" />}
          <span className={`font-medium ${isPrimary ? 'text-foreground' : 'text-foreground/80'}`}>{domain.domain}</span>
        </div>
        <span className="text-[11px] font-medium text-muted">{proficiencyLabel(domain.proficiency_level)}</span>
      </div>
      <div className="h-1.5 w-full rounded-full bg-foreground/8">
        <div className={`h-1.5 rounded-full transition-all duration-500 ${isPrimary ? 'bg-accent' : 'bg-violet-500/60'}`} style={{ width: `${domain.confidence_score * 100}%` }} />
      </div>
    </div>
  );
}

function JobMatchSection({ report }: { report: JobMatchReport }) {
  const bars = [
    { label: 'Skills', value: report.skills_match_percentage },
    { label: 'Responsibilities', value: report.responsibility_match_percentage },
    { label: 'Keywords', value: report.keyword_match_percentage },
  ];

  return (
    <section className="space-y-3">
      <SectionTitle icon={<Target size={18} className="text-emerald-500" />} title="Job Match" />
      <div className="rounded-lg border border-border bg-surface p-5 space-y-4">
        <div className="flex items-center gap-4">
          <CircularProgress value={report.overall_job_match_score} size={80} strokeWidth={6} label="Match" />
          <div className="flex-1 space-y-3">
            {bars.map(({ label, value }) => (
              <div key={label} className="space-y-1">
                <div className="flex justify-between text-xs">
                  <span className="text-muted">{label}</span>
                  <span className={`font-medium ${scoreColorClass(value)}`}>{value}%</span>
                </div>
                <div className="h-1.5 w-full rounded-full bg-foreground/8">
                  <div className={`h-1.5 rounded-full ${barBgClass(value)}`} style={{ width: `${value}%` }} />
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}
