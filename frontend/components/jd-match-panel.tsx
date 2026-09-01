'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import {
  isUsableCachedJdMatch,
  useJdMatchStore,
} from '@/stores/jd-match-store';
import type { JdMatchResult } from '@/types/jd-match';
import {
  Target,
  Spinner,
  CheckCircle,
  Warning,
  Wrench,
  Brain,
} from '@phosphor-icons/react';
import { motion } from 'motion/react';
import { apiFetch } from '@/lib/api-client';
import { useI18n } from '@/lib/i18n';

interface JdMatchPanelProps {
  fileId: string;
}

/**
 * Shows JD fit for a CV using the campaign JD (never asks HR to paste).
 * Auto-triggers match when a campaign JD exists and no result is stored yet.
 */
export function JdMatchPanel({ fileId }: JdMatchPanelProps) {
  const { t, locale } = useI18n();
  const { matchResult, isLoading, error, matchAgainstCampaign, fetchMatchResult } =
    useJdMatchStore();
  const startedRef = useRef(false);
  const matchedLocaleRef = useRef<string | null>(null);
  const localeRef = useRef(locale);
  const [campaignTitle, setCampaignTitle] = useState<string | null>(null);
  const [hasJd, setHasJd] = useState(false);
  const [campaignId, setCampaignId] = useState<string | null>(null);
  const [contextLoading, setContextLoading] = useState(true);

  useEffect(() => {
    localeRef.current = locale;
  }, [locale]);

  const bootstrap = useCallback(async () => {
    setContextLoading(true);
    matchedLocaleRef.current = null;
    try {
      const ctxRes = await apiFetch(`/cv/${fileId}/campaign-context`);
      await fetchMatchResult(fileId);

      if (ctxRes.ok) {
        const ctx = await ctxRes.json();
        setHasJd(Boolean(ctx.has_jd));
        setCampaignTitle(ctx.campaign_title ?? null);
        setCampaignId(ctx.campaign_id ?? null);

        if (ctx.has_jd && !startedRef.current) {
          startedRef.current = true;
          const lang = localeRef.current;
          const existing = useJdMatchStore.getState().matchResult;
          if (!isUsableCachedJdMatch(existing, lang)) {
            await matchAgainstCampaign(fileId, lang);
          }
          matchedLocaleRef.current = lang;
        }
      }
    } finally {
      setContextLoading(false);
    }
  }, [fileId, fetchMatchResult, matchAgainstCampaign]);

  useEffect(() => {
    startedRef.current = false;
    void bootstrap();
  }, [bootstrap]);

  useEffect(() => {
    if (!hasJd || contextLoading) return;
    if (!startedRef.current) return;
    if (matchedLocaleRef.current === locale) return;
    matchedLocaleRef.current = locale;
    void matchAgainstCampaign(fileId, locale);
  }, [locale, fileId, hasJd, contextLoading, matchAgainstCampaign]);

  if (contextLoading || isLoading) {
    return (
      <div className="flex items-center gap-2.5 rounded-lg border border-border bg-surface p-4 text-sm text-muted">
        <span className="relative flex h-5 w-5 shrink-0 items-center justify-center">
          <span className="absolute h-4 w-4 animate-ping rounded-full bg-accent/20" />
          <Brain size={16} className="relative text-accent" weight="duotone" />
        </span>
        <span className="font-medium text-foreground">{t('cvAnalysis.jdMatching')}</span>
      </div>
    );
  }

  if (!hasJd) {
    return (
      <div className="rounded-lg border border-border bg-surface p-4 text-sm text-muted">
        {t('cvAnalysis.jdMissing')}
        {campaignId ? (
          <>
            {' '}
            <Link
              href={`/campaigns/${campaignId}`}
              className="text-accent hover:underline"
            >
              {campaignTitle ?? t('nav.campaigns')}
            </Link>
          </>
        ) : null}
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {campaignTitle ? (
        <p className="text-sm text-muted">
          {t('cvAnalysis.jdFromCampaign')}{' '}
          {campaignId ? (
            <Link
              href={`/campaigns/${campaignId}`}
              className="font-medium text-accent hover:underline"
            >
              {campaignTitle}
            </Link>
          ) : (
            <span className="font-medium text-foreground">{campaignTitle}</span>
          )}
        </p>
      ) : null}

      {error && (
        <div
          role="alert"
          className="rounded-md border border-destructive/20 bg-destructive/5 p-3 text-sm text-destructive"
        >
          {error}
        </div>
      )}

      {matchResult ? (
        <FitResultDisplay result={matchResult} />
      ) : (
        <div className="rounded-lg border border-border bg-surface p-4 text-sm text-muted">
          {t('cvAnalysis.jdPending')}
        </div>
      )}
    </div>
  );
}

export function FitResultDisplay({ result }: { result: JdMatchResult }) {
  const { t } = useI18n();
  const fit =
    result.overall_score.score >= 80
      ? {
          label: t('cvAnalysis.fitStrong'),
          className: 'bg-success/10 text-success border-success/20',
        }
      : result.overall_score.score >= 60
        ? {
            label: t('cvAnalysis.fitModerate'),
            className: 'bg-warning/10 text-warning border-warning/20',
          }
        : {
            label: t('cvAnalysis.fitWeak'),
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
            className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium ${fit.className}`}
          >
            <Target size={12} />
            {fit.label}
          </span>
          <div className="text-xs text-muted">
            {t('cvAnalysis.levelExpected')}{' '}
            <span className="font-medium text-foreground">
              {result.level_match.expected_level}
            </span>
            <span className="mx-1.5">→</span>
            {t('cvAnalysis.levelDetected')}{' '}
            <span className="font-medium text-foreground">
              {result.level_match.detected_level}
            </span>
          </div>
        </div>
        <p className="text-sm leading-relaxed text-foreground">
          {result.summary_verdict}
        </p>
        <div className="grid grid-cols-3 gap-2 text-center text-xs">
          <ScoreCell label={t('cvAnalysis.scoreSkills')} value={result.skills_score.score} />
          <ScoreCell
            label={t('cvAnalysis.scoreExperience')}
            value={result.experience_score.score}
          />
          <ScoreCell label={t('cvAnalysis.scoreOverall')} value={result.overall_score.score} />
        </div>
      </div>

      {matchedSkills.length > 0 && (
        <div className="rounded-lg border border-border bg-surface p-4">
          <h4 className="mb-2 flex items-center gap-1.5 text-xs font-medium uppercase tracking-wide text-muted">
            <CheckCircle size={14} className="text-success" />
            {t('cvAnalysis.matchedSkills')}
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
            {t('cvAnalysis.criticalGaps')}
          </h4>
          <ul className="space-y-1.5 text-sm">
            {criticalSkills.map((s) => (
              <li key={s.skill_name} className="text-foreground">
                {s.skill_name}
                {s.reasoning ? (
                  <span className="text-muted">: {s.reasoning}</span>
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
            {t('cvAnalysis.screeningNotes')}
          </h4>
          <ul className="space-y-1.5 text-sm text-foreground">
            {topImprovements.map((item) => (
              <li key={`${item.priority}-${item.title}`}>
                <span className="font-medium">{item.title}</span>
                {item.description ? (
                  <span className="text-muted">: {item.description}</span>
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
