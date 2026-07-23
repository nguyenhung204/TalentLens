'use client';

import { useState, useCallback } from 'react';
import { useJdMatchStore } from '@/stores/jd-match-store';
import type { JdMatchResult } from '@/types/jd-match';
import {
  Target,
  FileText,
  Spinner,
  CheckCircle,
  Warning,
  Wrench,
} from '@phosphor-icons/react';
import { motion } from 'motion/react';

interface JdMatchPanelProps {
  fileId: string;
}

export function JdMatchPanel({ fileId }: JdMatchPanelProps) {
  const { matchResult, isLoading, error, matchByJdText } = useJdMatchStore();
  const [jdText, setJdText] = useState('');

  const handleMatchByJd = useCallback(async () => {
    if (!jdText.trim()) return;
    await matchByJdText(fileId, jdText.trim());
  }, [fileId, jdText, matchByJdText]);

  return (
    <div className="space-y-4">
      <div className="space-y-3">
        <div>
          <label htmlFor="jdText" className="mb-1.5 flex items-center gap-1.5 text-sm font-medium">
            <FileText size={16} />
            Paste job description
          </label>
          <textarea
            id="jdText"
            value={jdText}
            onChange={(e) => setJdText(e.target.value)}
            placeholder="Paste the full job description here..."
            rows={8}
            className="field-control min-h-40 resize-y"
          />
          <p className="mt-1 text-xs text-muted">
            {jdText.length > 0
              ? `${jdText.split(/\s+/).filter(Boolean).length} words`
              : 'Compare this CV against a real JD (skills, responsibilities, years of experience).'}
          </p>
        </div>
        <button
          type="button"
          onClick={handleMatchByJd}
          disabled={isLoading || jdText.trim().length < 50}
          className="flex w-full items-center justify-center gap-2 rounded-md bg-accent px-3.5 py-2 text-sm font-medium text-white transition-colors hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-50"
        >
          {isLoading ? (
            <>
              <Spinner size={16} className="animate-spin" />
              Analyzing...
            </>
          ) : (
            <>
              <Target size={16} />
              Match against JD
            </>
          )}
        </button>
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-md border border-destructive/20 bg-destructive/5 p-3 text-sm text-destructive"
        >
          {error}
        </div>
      )}
      {matchResult && <FitResultDisplay result={matchResult} />}
    </div>
  );
}

function FitResultDisplay({ result }: { result: JdMatchResult }) {
  const fit =
    result.overall_score.score >= 80
      ? {
          label: 'Strong fit',
          className: 'bg-success/10 text-success border-success/20',
        }
      : result.overall_score.score >= 60
        ? {
            label: 'Moderate fit',
            className: 'bg-warning/10 text-warning border-warning/20',
          }
        : {
            label: 'Weak fit',
            className: 'bg-destructive/10 text-destructive border-destructive/20',
          };

  const topImprovements = (result.improvements ?? []).slice(0, 4);
  const criticalSkills = (result.skill_details ?? [])
    .filter((s) => s.status === 'missing_critical')
    .slice(0, 6);
  const matchedSkills = (result.skill_details ?? [])
    .filter((s) => s.status === 'matched')
    .slice(0, 8);

  return (
    <motion.div
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      className="space-y-3"
    >
      <div className="space-y-3 rounded-lg border border-border bg-surface p-4">
        <div className="flex flex-wrap items-center gap-3">
          <span
            className={`rounded-full border px-2.5 py-1 text-xs font-medium ${fit.className}`}
          >
            {fit.label}
          </span>
          <div className="text-xs text-muted">
            Expected{' '}
            <span className="font-medium text-foreground">
              {result.level_match.expected_level}
            </span>
            <span className="mx-1.5">→</span>
            Detected{' '}
            <span className="font-medium text-foreground">
              {result.level_match.detected_level}
            </span>
          </div>
        </div>
        <p className="text-sm leading-relaxed text-foreground">
          {result.summary_verdict}
        </p>
        <div className="grid grid-cols-3 gap-2 text-center text-xs">
          <ScoreCell label="Skills" value={result.skills_score.score} />
          <ScoreCell label="Experience" value={result.experience_score.score} />
          <ScoreCell label="Overall" value={result.overall_score.score} />
        </div>
      </div>

      {matchedSkills.length > 0 && (
        <div className="rounded-lg border border-border bg-surface p-4">
          <h4 className="mb-2 flex items-center gap-1.5 text-xs font-medium uppercase tracking-wide text-muted">
            <CheckCircle size={14} className="text-success" />
            Matched skills
          </h4>
          <div className="flex flex-wrap gap-1.5">
            {matchedSkills.map((s) => (
              <span
                key={s.skill_name}
                className="rounded-md bg-success/8 px-2 py-0.5 text-xs text-foreground"
              >
                {s.skill_name}
              </span>
            ))}
          </div>
        </div>
      )}

      {criticalSkills.length > 0 && (
        <div className="rounded-lg border border-border bg-surface p-4">
          <h4 className="mb-2 flex items-center gap-1.5 text-xs font-medium uppercase tracking-wide text-muted">
            <Warning size={14} className="text-warning" />
            Critical gaps vs JD
          </h4>
          <ul className="space-y-1.5 text-sm">
            {criticalSkills.map((s) => (
              <li key={s.skill_name} className="text-foreground">
                {s.skill_name}
                {s.reasoning ? (
                  <span className="text-muted"> — {s.reasoning}</span>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      )}

      {topImprovements.length > 0 && (
        <div className="rounded-lg border border-border bg-surface p-4">
          <h4 className="mb-2 flex items-center gap-1.5 text-xs font-medium uppercase tracking-wide text-muted">
            <Wrench size={14} className="text-accent" />
            Screening notes
          </h4>
          <ul className="space-y-1.5 text-sm text-foreground">
            {topImprovements.map((item) => (
              <li key={`${item.priority}-${item.title}`}>
                <span className="font-medium">{item.title}</span>
                {item.description ? (
                  <span className="text-muted"> — {item.description}</span>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      )}
    </motion.div>
  );
}

function ScoreCell({ label, value }: { label: string; value: number }) {
  return (
    <div className="rounded-md bg-foreground/3 px-2 py-2">
      <div className="text-[10px] uppercase tracking-wide text-muted">{label}</div>
      <div className="mt-0.5 text-sm font-semibold tabular-nums text-foreground">
        {value}
      </div>
    </div>
  );
}
