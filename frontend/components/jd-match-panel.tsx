'use client';

import { useState, useCallback } from 'react';
import { useJdMatchStore } from '@/stores/jd-match-store';
import type { JdMatchResult, ScoreExplanation, SkillEvidence, ImprovementAction, SkillFrequency, FormatCheck, ContentIssue, RadarScores } from '@/types/jd-match';
import {
  Target,
  Briefcase,
  FileText,
  Spinner,
  CheckCircle,
  XCircle,
  Warning,
  ArrowUp,
  ArrowDown,
  Lightbulb,
  Star,
  CaretDown,
  CaretRight,
  Info,
  Wrench,
  Quotes,
  Scales,
} from '@phosphor-icons/react';
import { motion, AnimatePresence } from 'motion/react';

interface JdMatchPanelProps {
  fileId: string;
}

type TabMode = 'by_title' | 'by_jd_text';

export function JdMatchPanel({ fileId }: JdMatchPanelProps) {
  const { matchResult, isLoading, error, matchByTitle, matchByJdText, clearMatch } =
    useJdMatchStore();
  const [activeTab, setActiveTab] = useState<TabMode>('by_title');
  const [targetRole, setTargetRole] = useState('');
  const [yearsExperience, setYearsExperience] = useState(3);
  const [jdText, setJdText] = useState('');

  const handleMatchByTitle = useCallback(async () => {
    if (!targetRole.trim()) return;
    await matchByTitle(fileId, targetRole.trim(), yearsExperience);
  }, [fileId, targetRole, yearsExperience, matchByTitle]);

  const handleMatchByJd = useCallback(async () => {
    if (!jdText.trim()) return;
    await matchByJdText(fileId, jdText.trim());
  }, [fileId, jdText, matchByJdText]);

  return (
    <div className="space-y-4">
      {/* Tab Selector */}
      <div className="flex rounded-lg border border-border bg-surface p-1 gap-1">
        <TabButton active={activeTab === 'by_title'} onClick={() => { setActiveTab('by_title'); clearMatch(); }} icon={<Briefcase size={16} />} label="By Job Title" />
        <TabButton active={activeTab === 'by_jd_text'} onClick={() => { setActiveTab('by_jd_text'); clearMatch(); }} icon={<FileText size={16} />} label="By JD Text" />
      </div>

      {/* Form */}
      <AnimatePresence mode="wait">
        {activeTab === 'by_title' ? (
          <motion.div key="by_title" initial={{ opacity: 0, x: -10 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: 10 }} className="space-y-3">
            <div className="space-y-2">
              <label htmlFor="targetRole" className="text-xs font-medium text-muted uppercase tracking-wide">Target Role</label>
              <input id="targetRole" type="text" value={targetRole} onChange={(e) => setTargetRole(e.target.value)} placeholder="e.g., Backend Engineer, Frontend Developer, DevOps..." className="w-full rounded-md border border-border bg-surface px-3 py-2 text-sm text-foreground placeholder:text-muted focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent" />
            </div>
            <div className="space-y-2">
              <label htmlFor="yearsExp" className="text-xs font-medium text-muted uppercase tracking-wide">Years of Experience</label>
              <div className="flex items-center gap-3">
                <input id="yearsExp" type="range" min={0} max={15} value={yearsExperience} onChange={(e) => setYearsExperience(Number(e.target.value))} className="flex-1 accent-accent" />
                <span className="w-20 text-center text-sm font-semibold text-foreground">{yearsExperience} {yearsExperience === 1 ? 'year' : 'years'}</span>
              </div>
              <p className="text-xs text-muted">Expected level: <strong className="text-foreground">{getLevelLabel(yearsExperience)}</strong></p>
            </div>
            <button onClick={handleMatchByTitle} disabled={isLoading || !targetRole.trim()} className="w-full rounded-md bg-accent px-4 py-2.5 text-sm font-medium text-white transition-colors hover:bg-accent-hover disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2">
              {isLoading ? <><Spinner size={16} className="animate-spin" />Analyzing...</> : <><Target size={16} />Analyze Match</>}
            </button>
          </motion.div>
        ) : (
          <motion.div key="by_jd_text" initial={{ opacity: 0, x: 10 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -10 }} className="space-y-3">
            <div className="space-y-2">
              <label htmlFor="jdText" className="text-xs font-medium text-muted uppercase tracking-wide">Paste Job Description</label>
              <textarea id="jdText" value={jdText} onChange={(e) => setJdText(e.target.value)} placeholder="Paste the full job description here..." rows={8} className="w-full rounded-md border border-border bg-surface px-3 py-2 text-sm text-foreground placeholder:text-muted focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent resize-y" />
              <p className="text-xs text-muted">{jdText.length > 0 ? `${jdText.split(/\s+/).length} words` : 'Supports plain text or formatted JD'}</p>
            </div>
            <button onClick={handleMatchByJd} disabled={isLoading || jdText.trim().length < 50} className="w-full rounded-md bg-accent px-4 py-2.5 text-sm font-medium text-white transition-colors hover:bg-accent-hover disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2">
              {isLoading ? <><Spinner size={16} className="animate-spin" />Analyzing...</> : <><Target size={16} />Match Against JD</>}
            </button>
          </motion.div>
        )}
      </AnimatePresence>

      {error && <div role="alert" className="rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-700 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-400">{error}</div>}
      {matchResult && <EnrichedResultDisplay result={matchResult} />}
    </div>
  );
}

// ─── Tab Button ──────────────────────────────────────────────────

function TabButton({ active, onClick, icon, label }: { active: boolean; onClick: () => void; icon: React.ReactNode; label: string }) {
  return (
    <button onClick={onClick} className={`flex-1 flex items-center justify-center gap-1.5 rounded-md px-3 py-2 text-xs font-medium transition-colors ${active ? 'bg-accent text-white shadow-sm' : 'text-muted hover:text-foreground hover:bg-foreground/4'}`}>
      {icon}{label}
    </button>
  );
}

// ─── Enriched Result Display ─────────────────────────────────────

function EnrichedResultDisplay({ result }: { result: JdMatchResult }) {
  const [expandedSections, setExpandedSections] = useState<Set<string>>(new Set(['verdict']));

  const toggle = (key: string) => {
    setExpandedSections(prev => {
      const next = new Set(prev);
      next.has(key) ? next.delete(key) : next.add(key);
      return next;
    });
  };

  const isOpen = (key: string) => expandedSections.has(key);

  return (
    <motion.div initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} className="space-y-3">
      {/* Verdict Banner */}
      <div className="rounded-lg border border-accent/20 bg-accent/[0.03] p-4">
        <p className="text-sm text-foreground leading-relaxed">{result.summary_verdict}</p>
        <p className="mt-2 text-[10px] text-muted flex items-center gap-1">
          <Scales size={12} />
          {result.scoring_methodology}
        </p>
      </div>

      {/* Score Overview with Expandable Reasoning */}
      <div className="rounded-lg border border-border bg-surface p-5 space-y-4">
        <div className="flex items-center gap-4">
          <CircularScore value={result.overall_score.score} size={100} label="Match" />
          <div className="flex-1 space-y-2.5">
            <ScoreBarWithReasoning label="Skills" data={result.skills_score} weight={40} />
            <ScoreBarWithReasoning label="Experience" data={result.experience_score} weight={35} />
            <ScoreBarWithReasoning label="Keywords" data={result.keyword_score} weight={25} />
          </div>
        </div>
        {/* Overall reasoning */}
        {result.overall_score.reasoning && (
          <p className="text-xs text-muted leading-relaxed border-t border-border pt-3 mt-2">{result.overall_score.reasoning}</p>
        )}
      </div>

      {/* Level Match */}
      <CollapsibleSection title="Level Assessment" icon={<Scales size={16} className="text-violet-500" />} isOpen={isOpen('level')} onToggle={() => toggle('level')}>
        <LevelMatchDisplay level={result.level_match} />
      </CollapsibleSection>

      {/* Skill Details */}
      <CollapsibleSection title={`Skill Analysis (${result.skill_details.length} skills)`} icon={<Star size={16} className="text-amber-500" />} isOpen={isOpen('skills')} onToggle={() => toggle('skills')}>
        <SkillDetailsDisplay skills={result.skill_details} />
      </CollapsibleSection>

      {/* Improvements */}
      {result.improvements.length > 0 && (
        <CollapsibleSection title={`Action Plan (${result.improvements.length} items)`} icon={<Wrench size={16} className="text-accent" />} isOpen={isOpen('improvements')} onToggle={() => toggle('improvements')}>
          <ImprovementsDisplay items={result.improvements} />
        </CollapsibleSection>
      )}

      {/* Quick Insights: Strengths + Gaps */}
      {(result.top_strengths.length > 0 || result.critical_gaps.length > 0) && (
        <div className="grid gap-3 sm:grid-cols-2">
          {result.top_strengths.length > 0 && <InsightCard title="Top Strengths" items={result.top_strengths} icon={<CheckCircle size={14} className="text-green-500" weight="fill" />} borderClass="border-green-100 dark:border-green-500/20" />}
          {result.critical_gaps.length > 0 && <InsightCard title="Critical Gaps" items={result.critical_gaps} icon={<Warning size={14} className="text-red-500" weight="fill" />} borderClass="border-red-100 dark:border-red-500/20" />}
        </div>
      )}

      {/* ATS Keywords */}
      {result.ats_keywords_to_add.length > 0 && (
        <div className="rounded-lg border border-border bg-surface p-4 space-y-2">
          <div className="flex items-center gap-2">
            <Lightbulb size={14} className="text-accent" />
            <span className="text-xs font-medium text-muted uppercase tracking-wide">Add these keywords to improve ATS score</span>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {result.ats_keywords_to_add.map((kw) => (
              <span key={kw} className="inline-flex items-center rounded-full border border-accent/20 bg-accent/5 px-2.5 py-1 text-xs font-medium text-accent">+ {kw}</span>
            ))}
          </div>
        </div>
      )}

      {/* Skill Frequency Table */}
      {result.skill_frequencies && result.skill_frequencies.length > 0 && (
        <CollapsibleSection title={`Keyword Frequency (${result.skill_frequencies.length})`} icon={<Target size={16} className="text-blue-500" />} isOpen={isOpen('freq')} onToggle={() => toggle('freq')}>
          <SkillFrequencyTable skills={result.skill_frequencies} />
        </CollapsibleSection>
      )}

      {/* Format & Sections */}
      {(result.format_check || result.section_presence) && (
        <CollapsibleSection title="Format & Structure" icon={<CheckCircle size={16} className="text-teal-500" />} isOpen={isOpen('format')} onToggle={() => toggle('format')}>
          <FormatAndSections format={result.format_check} sections={result.section_presence} tone={result.tone_analysis} />
        </CollapsibleSection>
      )}

      {/* Content Quality Issues */}
      {result.content_issues && result.content_issues.length > 0 && (
        <CollapsibleSection title={`Content Issues (${result.content_issues.length})`} icon={<Warning size={16} className="text-orange-500" />} isOpen={isOpen('content')} onToggle={() => toggle('content')}>
          <ContentIssuesDisplay issues={result.content_issues} />
        </CollapsibleSection>
      )}

      {/* Radar Chart */}
      {result.radar_scores && (
        <div className="rounded-lg border border-border bg-surface p-4">
          <span className="text-xs font-medium text-muted uppercase tracking-wide">Overall Assessment</span>
          <RadarChartDisplay scores={result.radar_scores} />
        </div>
      )}
    </motion.div>
  );
}

// ─── Collapsible Section ─────────────────────────────────────────

function CollapsibleSection({ title, icon, isOpen, onToggle, children }: { title: string; icon: React.ReactNode; isOpen: boolean; onToggle: () => void; children: React.ReactNode }) {
  return (
    <div className="rounded-lg border border-border bg-surface overflow-hidden">
      <button onClick={onToggle} className="w-full flex items-center gap-2 px-4 py-3 text-left hover:bg-foreground/[0.02] transition-colors">
        {icon}
        <span className="flex-1 text-sm font-medium text-foreground">{title}</span>
        {isOpen ? <CaretDown size={14} className="text-muted" /> : <CaretRight size={14} className="text-muted" />}
      </button>
      <AnimatePresence>
        {isOpen && (
          <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={{ duration: 0.2 }} className="overflow-hidden">
            <div className="px-4 pb-4 pt-1">{children}</div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

// ─── Score Bar with Reasoning ────────────────────────────────────

function ScoreBarWithReasoning({ label, data, weight }: { label: string; data: ScoreExplanation; weight: number }) {
  const [showDetail, setShowDetail] = useState(false);
  const color = data.score >= 80 ? 'bg-green-500' : data.score >= 60 ? 'bg-yellow-500' : data.score >= 40 ? 'bg-orange-500' : 'bg-red-500';
  const textColor = data.score >= 80 ? 'text-green-600 dark:text-green-400' : data.score >= 60 ? 'text-yellow-600 dark:text-yellow-400' : data.score >= 40 ? 'text-orange-600 dark:text-orange-400' : 'text-red-600 dark:text-red-400';

  return (
    <div className="space-y-1">
      <div className="flex justify-between items-center text-xs">
        <button onClick={() => setShowDetail(!showDetail)} className="flex items-center gap-1 text-muted hover:text-foreground transition-colors">
          {label} <span className="text-[10px] opacity-60">×{weight}%</span>
          <Info size={10} className="opacity-50" />
        </button>
        <span className={`font-semibold tabular-nums ${textColor}`}>{data.score}%</span>
      </div>
      <div className="h-1.5 w-full rounded-full bg-foreground/8">
        <div className={`h-1.5 rounded-full transition-all duration-700 ${color}`} style={{ width: `${data.score}%` }} />
      </div>
      <AnimatePresence>
        {showDetail && data.reasoning && (
          <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} className="overflow-hidden">
            <p className="text-[11px] text-muted leading-relaxed pt-1 pl-1 border-l-2 border-accent/20">{data.reasoning}</p>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

// ─── Level Match Display ─────────────────────────────────────────

function LevelMatchDisplay({ level }: { level: JdMatchResult['level_match'] }) {
  return (
    <div className="space-y-3">
      <div className="flex items-center gap-3 flex-wrap">
        <LevelBadge label="Expected" level={level.expected_level} />
        <span className="text-muted text-lg">→</span>
        <LevelBadge label="Detected" level={level.detected_level} />
        {level.is_match ? (
          <span className="ml-auto rounded-full bg-green-50 px-2.5 py-1 text-xs font-medium text-green-700 dark:bg-green-500/10 dark:text-green-400 flex items-center gap-1"><CheckCircle size={12} weight="fill" />Level Match</span>
        ) : (
          <span className="ml-auto rounded-full bg-orange-50 px-2.5 py-1 text-xs font-medium text-orange-700 dark:bg-orange-500/10 dark:text-orange-400 flex items-center gap-1"><Warning size={12} weight="fill" />{level.level_gap === 'underqualified' ? 'Under-qualified' : 'Over-qualified'}</span>
        )}
      </div>
      {level.years_detected > 0 && (
        <p className="text-xs text-muted">Estimated experience from CV: <strong className="text-foreground">{level.years_detected} years</strong></p>
      )}
      {level.explanation && (
        <div className="rounded-md bg-foreground/[0.02] border border-border p-3">
          <p className="text-xs text-foreground/80 leading-relaxed">{level.explanation}</p>
        </div>
      )}
      {level.evidence_points.length > 0 && (
        <div className="space-y-1.5">
          <span className="text-[10px] text-muted uppercase tracking-wide font-medium">Evidence from CV:</span>
          {level.evidence_points.map((ep, i) => (
            <div key={i} className="flex items-start gap-2 text-xs text-foreground/70">
              <Quotes size={10} className="mt-0.5 shrink-0 text-accent/60" />
              <span className="italic leading-relaxed">{ep}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function LevelBadge({ label, level }: { label: string; level: string }) {
  return (
    <div className="text-center">
      <p className="text-[10px] text-muted uppercase tracking-wide">{label}</p>
      <p className="text-sm font-semibold text-foreground">{level}</p>
    </div>
  );
}

// ─── Skill Details Display ───────────────────────────────────────

function SkillDetailsDisplay({ skills }: { skills: SkillEvidence[] }) {
  const matched = skills.filter(s => s.status === 'matched');
  const critical = skills.filter(s => s.status === 'missing_critical');
  const nice = skills.filter(s => s.status === 'missing_nice_to_have');

  return (
    <div className="space-y-4">
      {matched.length > 0 && (
        <SkillGroup title={`Matched (${matched.length})`} skills={matched} statusColor="border-green-200 bg-green-50/50 dark:border-green-500/20 dark:bg-green-500/5" dotColor="bg-green-500" />
      )}
      {critical.length > 0 && (
        <SkillGroup title={`Missing Critical (${critical.length})`} skills={critical} statusColor="border-red-200 bg-red-50/50 dark:border-red-500/20 dark:bg-red-500/5" dotColor="bg-red-500" />
      )}
      {nice.length > 0 && (
        <SkillGroup title={`Nice-to-Have (${nice.length})`} skills={nice} statusColor="border-yellow-200 bg-yellow-50/50 dark:border-yellow-500/20 dark:bg-yellow-500/5" dotColor="bg-yellow-500" />
      )}
    </div>
  );
}

function SkillGroup({ title, skills, statusColor, dotColor }: { title: string; skills: SkillEvidence[]; statusColor: string; dotColor: string }) {
  return (
    <div className="space-y-2">
      <span className="text-[10px] font-medium text-muted uppercase tracking-wide">{title}</span>
      <div className="space-y-1.5">
        {skills.map((skill) => (
          <SkillCard key={skill.skill_name} skill={skill} statusColor={statusColor} dotColor={dotColor} />
        ))}
      </div>
    </div>
  );
}

function SkillCard({ skill, statusColor, dotColor }: { skill: SkillEvidence; statusColor: string; dotColor: string }) {
  const [expanded, setExpanded] = useState(false);

  return (
    <div className={`rounded-md border p-2.5 ${statusColor} transition-colors`}>
      <button onClick={() => setExpanded(!expanded)} className="w-full flex items-start gap-2 text-left">
        <span className={`mt-1.5 h-2 w-2 rounded-full shrink-0 ${dotColor}`} />
        <div className="flex-1 min-w-0">
          <span className="text-xs font-medium text-foreground">{skill.skill_name}</span>
          {skill.source_section && <span className="ml-1.5 text-[10px] text-muted">({skill.source_section})</span>}
        </div>
        {(skill.reasoning || skill.evidence || skill.suggestion) && (
          expanded ? <CaretDown size={12} className="text-muted mt-0.5 shrink-0" /> : <CaretRight size={12} className="text-muted mt-0.5 shrink-0" />
        )}
      </button>
      <AnimatePresence>
        {expanded && (
          <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} className="overflow-hidden">
            <div className="mt-2 pl-4 space-y-1.5 text-[11px]">
              {skill.reasoning && <p className="text-foreground/70"><span className="font-medium text-muted">Why it matters:</span> {skill.reasoning}</p>}
              {skill.evidence && <p className="text-foreground/70 italic border-l-2 border-accent/30 pl-2">&ldquo;{skill.evidence}&rdquo;</p>}
              {skill.suggestion && <p className="text-accent font-medium">💡 {skill.suggestion}</p>}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

// ─── Improvements Display ────────────────────────────────────────

function ImprovementsDisplay({ items }: { items: ImprovementAction[] }) {
  return (
    <div className="space-y-3">
      {items.map((item, idx) => (
        <ImprovementCard key={idx} item={item} />
      ))}
    </div>
  );
}

function ImprovementCard({ item }: { item: ImprovementAction }) {
  const [expanded, setExpanded] = useState(false);
  const impactColor = item.impact === 'high' ? 'bg-red-100 text-red-700 dark:bg-red-500/10 dark:text-red-400' : item.impact === 'medium' ? 'bg-yellow-100 text-yellow-700 dark:bg-yellow-500/10 dark:text-yellow-400' : 'bg-blue-100 text-blue-700 dark:bg-blue-500/10 dark:text-blue-400';
  const categoryIcon = item.category === 'skills_gap' ? '🎯' : item.category === 'experience' ? '💼' : item.category === 'keywords' ? '🔑' : item.category === 'level' ? '📈' : '📝';

  return (
    <div className="rounded-md border border-border bg-foreground/[0.01] overflow-hidden">
      <button onClick={() => setExpanded(!expanded)} className="w-full flex items-center gap-2.5 px-3 py-2.5 text-left hover:bg-foreground/[0.02] transition-colors">
        <span className="flex h-5 w-5 items-center justify-center rounded-full bg-accent/10 text-[10px] font-bold text-accent shrink-0">{item.priority}</span>
        <span className="text-xs">{categoryIcon}</span>
        <span className="flex-1 text-xs font-medium text-foreground">{item.title}</span>
        <span className={`rounded-full px-1.5 py-0.5 text-[9px] font-semibold uppercase ${impactColor}`}>{item.impact}</span>
        {expanded ? <CaretDown size={12} className="text-muted shrink-0" /> : <CaretRight size={12} className="text-muted shrink-0" />}
      </button>
      <AnimatePresence>
        {expanded && (
          <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} className="overflow-hidden">
            <div className="px-3 pb-3 space-y-2.5 border-t border-border pt-2.5">
              <p className="text-xs text-foreground/80 leading-relaxed">{item.description}</p>
              {item.current_state && (
                <div className="rounded-md bg-red-50/50 dark:bg-red-500/5 border border-red-100 dark:border-red-500/10 p-2.5">
                  <p className="text-[10px] font-medium text-red-600 dark:text-red-400 uppercase tracking-wide mb-1">Current State</p>
                  <p className="text-xs text-foreground/70">{item.current_state}</p>
                </div>
              )}
              {item.suggested_change && (
                <div className="rounded-md bg-green-50/50 dark:bg-green-500/5 border border-green-100 dark:border-green-500/10 p-2.5">
                  <p className="text-[10px] font-medium text-green-600 dark:text-green-400 uppercase tracking-wide mb-1">Suggested Action</p>
                  <p className="text-xs text-foreground/70">{item.suggested_change}</p>
                </div>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

// ─── Insight Cards ───────────────────────────────────────────────

function InsightCard({ title, items, icon, borderClass }: { title: string; items: string[]; icon: React.ReactNode; borderClass: string }) {
  return (
    <div className={`rounded-lg border bg-surface p-3 space-y-2 ${borderClass}`}>
      <div className="flex items-center gap-1.5">
        {icon}
        <span className="text-xs font-medium text-muted uppercase tracking-wide">{title}</span>
      </div>
      <ul className="space-y-1.5">
        {items.map((item, idx) => (
          <li key={idx} className="text-xs text-foreground/80 leading-relaxed">• {item}</li>
        ))}
      </ul>
    </div>
  );
}

// ─── Circular Score ──────────────────────────────────────────────

function CircularScore({ value, size, label }: { value: number; size: number; label: string }) {
  const strokeWidth = 8;
  const radius = (size - strokeWidth) / 2;
  const circumference = 2 * Math.PI * radius;
  const pct = Math.min(Math.max(value, 0), 100);
  const offset = circumference - (pct / 100) * circumference;
  const color = pct >= 80 ? '#22c55e' : pct >= 60 ? '#eab308' : pct >= 40 ? '#f97316' : '#ef4444';

  return (
    <div className="relative inline-flex items-center justify-center shrink-0">
      <svg width={size} height={size} className="-rotate-90">
        <circle cx={size / 2} cy={size / 2} r={radius} fill="none" stroke="currentColor" strokeWidth={strokeWidth} className="text-foreground/8" />
        <circle cx={size / 2} cy={size / 2} r={radius} fill="none" stroke={color} strokeWidth={strokeWidth} strokeDasharray={circumference} strokeDashoffset={offset} strokeLinecap="round" className="transition-all duration-700" />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">
        <span className="text-2xl font-bold text-foreground tabular-nums">{Math.round(pct)}</span>
        <span className="text-[9px] text-muted uppercase tracking-wide">{label}</span>
      </div>
    </div>
  );
}

// ─── Helpers ─────────────────────────────────────────────────────

function getLevelLabel(years: number): string {
  if (years <= 1) return 'Junior';
  if (years <= 4) return 'Mid-level';
  if (years <= 7) return 'Senior';
  return 'Lead / Principal';
}

// ─── Skill Frequency Table ───────────────────────────────────────

function SkillFrequencyTable({ skills }: { skills: SkillFrequency[] }) {
  const required = skills.filter(s => s.is_required);
  const optional = skills.filter(s => !s.is_required);

  return (
    <div className="space-y-3">
      {required.length > 0 && (
        <div className="space-y-1">
          <span className="text-[10px] font-medium text-muted uppercase tracking-wide">Required Skills</span>
          <div className="rounded-md border border-border overflow-hidden">
            <table className="w-full text-xs">
              <thead>
                <tr className="bg-foreground/[0.02] border-b border-border">
                  <th className="text-left px-3 py-2 text-muted font-medium w-6"></th>
                  <th className="text-left px-3 py-2 text-muted font-medium">Skill</th>
                  <th className="text-center px-3 py-2 text-muted font-medium w-16">JD</th>
                  <th className="text-center px-3 py-2 text-muted font-medium w-16">CV</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {required.map((s) => (
                  <tr key={s.skill_name} className={s.status === 'missing' ? 'bg-red-50/30 dark:bg-red-500/5' : ''}>
                    <td className="px-3 py-2">{s.status === 'matched' ? <CheckCircle size={14} className="text-green-500" weight="fill" /> : <XCircle size={14} className="text-red-500" weight="fill" />}</td>
                    <td className="px-3 py-2 font-medium text-foreground">{s.skill_name}</td>
                    <td className="px-3 py-2 text-center text-muted tabular-nums">{s.jd_count}</td>
                    <td className="px-3 py-2 text-center tabular-nums">{s.cv_count > 0 ? <span className="text-green-600 dark:text-green-400 font-medium">{s.cv_count}</span> : <span className="text-red-500 font-medium">0</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
      {optional.length > 0 && (
        <div className="space-y-1">
          <span className="text-[10px] font-medium text-muted uppercase tracking-wide">Nice-to-Have</span>
          <div className="rounded-md border border-border overflow-hidden">
            <table className="w-full text-xs">
              <tbody className="divide-y divide-border">
                {optional.map((s) => (
                  <tr key={s.skill_name}>
                    <td className="px-3 py-2 w-6">{s.status === 'matched' ? <CheckCircle size={14} className="text-green-500" weight="fill" /> : <span className="h-3.5 w-3.5 rounded-full border border-border inline-block" />}</td>
                    <td className="px-3 py-2 text-foreground/80">{s.skill_name}</td>
                    <td className="px-3 py-2 text-center text-muted tabular-nums w-16">{s.jd_count}</td>
                    <td className="px-3 py-2 text-center tabular-nums w-16">{s.cv_count > 0 ? <span className="text-green-600 dark:text-green-400">{s.cv_count}</span> : <span className="text-muted">0</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
      <p className="text-[10px] text-muted italic">💡 Tip: Match keyword frequency with the JD. ATS systems prioritize repeated keywords.</p>
    </div>
  );
}

// ─── Format & Sections Display ───────────────────────────────────

function FormatAndSections({ format, sections, tone }: { format: FormatCheck | null; sections: JdMatchResult['section_presence']; tone: JdMatchResult['tone_analysis'] }) {
  return (
    <div className="space-y-4">
      {format && (
        <div className="space-y-2">
          <span className="text-[10px] font-medium text-muted uppercase tracking-wide">Formatting</span>
          <div className="grid gap-2 sm:grid-cols-3">
            <FormatBadge label="Date Format" passed={format.date_format_consistent} note={format.date_format_note} />
            <FormatBadge label="CV Length" passed={format.cv_length_appropriate} note={format.length_note} />
            <FormatBadge label="Bullet Points" passed={format.bullet_points_quality === 'good'} note={format.bullets_note} />
          </div>
        </div>
      )}
      {sections && (
        <div className="space-y-2">
          <span className="text-[10px] font-medium text-muted uppercase tracking-wide">Sections</span>
          <div className="flex flex-wrap gap-2">
            <SectionBadge label="Summary" present={sections.summary} />
            <SectionBadge label="Experience" present={sections.experience} />
            <SectionBadge label="Education" present={sections.education} />
            <SectionBadge label="Skills" present={sections.skills} />
            <SectionBadge label="Projects" present={sections.projects} />
          </div>
          {sections.missing_sections.length > 0 && (
            <p className="text-[11px] text-orange-600 dark:text-orange-400">⚠ Missing: {sections.missing_sections.join(', ')}</p>
          )}
        </div>
      )}
      {tone && (
        <div className="space-y-2">
          <span className="text-[10px] font-medium text-muted uppercase tracking-wide">Writing Style</span>
          <div className="flex items-center gap-2 flex-wrap">
            {tone.detected_tones.map(t => (
              <span key={t} className="rounded-full bg-accent/10 px-2.5 py-0.5 text-[11px] font-medium text-accent">#{t}</span>
            ))}
          </div>
          {tone.buzzwords_found.length > 0 && (
            <p className="text-[11px] text-orange-600 dark:text-orange-400">⚠ Buzzwords to remove: {tone.buzzwords_found.join(', ')}</p>
          )}
          <p className="text-[11px] text-muted">{tone.tone_note}</p>
        </div>
      )}
    </div>
  );
}

function FormatBadge({ label, passed, note }: { label: string; passed: boolean; note: string }) {
  return (
    <div className={`rounded-md border p-2.5 text-center ${passed ? 'border-green-200 bg-green-50/50 dark:border-green-500/20 dark:bg-green-500/5' : 'border-orange-200 bg-orange-50/50 dark:border-orange-500/20 dark:bg-orange-500/5'}`}>
      <div className="flex items-center justify-center gap-1 mb-1">
        {passed ? <CheckCircle size={12} className="text-green-500" weight="fill" /> : <Warning size={12} className="text-orange-500" weight="fill" />}
        <span className="text-[10px] font-medium text-foreground">{label}</span>
      </div>
      <span className={`text-xs font-bold ${passed ? 'text-green-600 dark:text-green-400' : 'text-orange-600 dark:text-orange-400'}`}>{passed ? 'PASS' : 'FIX'}</span>
    </div>
  );
}

function SectionBadge({ label, present }: { label: string; present: boolean }) {
  return (
    <span className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-medium border ${present ? 'border-green-200 text-green-700 bg-green-50 dark:border-green-500/20 dark:text-green-400 dark:bg-green-500/5' : 'border-red-200 text-red-700 bg-red-50 dark:border-red-500/20 dark:text-red-400 dark:bg-red-500/5'}`}>
      {present ? <CheckCircle size={10} weight="fill" /> : <XCircle size={10} weight="fill" />}
      {label}
    </span>
  );
}

// ─── Content Issues Display ──────────────────────────────────────

function ContentIssuesDisplay({ issues }: { issues: ContentIssue[] }) {
  return (
    <div className="space-y-2.5">
      {issues.map((issue, idx) => (
        <div key={idx} className="rounded-md border border-orange-200 bg-orange-50/30 dark:border-orange-500/20 dark:bg-orange-500/5 p-3 space-y-2">
          <div className="flex items-start gap-2">
            <Warning size={14} className="text-orange-500 mt-0.5 shrink-0" />
            <div className="flex-1 min-w-0 space-y-1.5">
              <p className="text-xs text-foreground/80 font-mono bg-foreground/[0.03] rounded px-2 py-1 border border-border">{issue.original_text}</p>
              <p className="text-[11px] text-orange-700 dark:text-orange-400">{issue.explanation}</p>
              <p className="text-[11px] text-green-700 dark:text-green-400 font-medium">💡 {issue.suggested_fix}</p>
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}

// ─── Radar Chart (CSS-based pentagon) ────────────────────────────

function RadarChartDisplay({ scores }: { scores: RadarScores }) {
  const axes = [
    { label: 'Content', value: scores.content },
    { label: 'Skills', value: scores.skills },
    { label: 'Format', value: scores.format },
    { label: 'Sections', value: scores.sections },
    { label: 'Style', value: scores.style },
  ];
  const avg = Math.round(axes.reduce((s, a) => s + a.value, 0) / axes.length);

  return (
    <div className="mt-3 flex items-center gap-6">
      {/* Simple bar-based radar alternative (more accessible than SVG pentagon) */}
      <div className="flex-1 space-y-2">
        {axes.map(({ label, value }) => {
          const color = value >= 80 ? 'bg-green-500' : value >= 60 ? 'bg-yellow-500' : value >= 40 ? 'bg-orange-500' : 'bg-red-500';
          return (
            <div key={label} className="flex items-center gap-2">
              <span className="w-16 text-[11px] text-muted text-right">{label}</span>
              <div className="flex-1 h-2 rounded-full bg-foreground/8">
                <div className={`h-2 rounded-full transition-all duration-700 ${color}`} style={{ width: `${value}%` }} />
              </div>
              <span className="w-8 text-[11px] font-medium text-foreground tabular-nums">{value}</span>
            </div>
          );
        })}
      </div>
      {/* Average score circle */}
      <div className="shrink-0">
        <CircularScore value={avg} size={70} label="Avg" />
      </div>
    </div>
  );
}
