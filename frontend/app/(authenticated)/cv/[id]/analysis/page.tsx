'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { ArrowLeft, Brain, Warning, XCircle, Check } from '@phosphor-icons/react';
import { useI18n } from '@/lib/i18n';
import { apiFetch } from '@/lib/api-client';
import {
  isUsableCachedJdMatch,
  useJdMatchStore,
} from '@/stores/jd-match-store';
import { JdBriefingPanel } from '@/components/jd-briefing-panel';
import { CvSidePreview } from '@/components/cv-side-preview';
import { useCvAnalysisProgress } from '@/hooks/use-websocket';

/**
 * Animated progress card shown while the AI pipeline runs.
 *
 * Prefers real-time WebSocket progress (percent, message from the backend
 * pipeline) when available; falls back to a timer-based stage stepper so the
 * UI never shows "stuck" even if the WS connection drops mid-run.
 *
 * NOTE: both branches are rendered in the same function — hooks must be
 * called unconditionally at the top regardless of which branch actually
 * renders, per React's Rules of Hooks.
 */
function AiProgressPanel({ fileId }: { fileId: string }) {
  const { t } = useI18n();
  const { progress } = useCvAnalysisProgress(fileId);

  const STAGES = [
    { key: 'aiStage1', durationMs: 5000 },
    { key: 'aiStage2', durationMs: 10000 },
    { key: 'aiStage3', durationMs: 99999 },
  ] as const;

  const [stageIdx, setStageIdx] = useState(0);

  useEffect(() => {
    if (stageIdx >= STAGES.length - 1) return;
    const timer = setTimeout(() => {
      setStageIdx((i) => Math.min(i + 1, STAGES.length - 1));
    }, STAGES[stageIdx].durationMs);
    return () => clearTimeout(timer);
  }, [stageIdx]);

  const showRealProgress =
    progress != null && progress.status === 'processing' && progress.progress > 0;

  return (
    <div className="flex min-h-[45vh] flex-col items-center justify-center gap-6 rounded-xl border border-border bg-surface px-6 py-10">
      {/* Animated brain icon with subtle pulse ring */}
      <div className="relative flex items-center justify-center">
        <span className="absolute h-16 w-16 animate-ping rounded-full bg-accent/10" />
        <span className="relative flex h-12 w-12 items-center justify-center rounded-full bg-accent/10">
          <Brain size={24} className="text-accent" weight="duotone" />
        </span>
      </div>

      {/* Headline */}
      <div className="space-y-1 text-center">
        <p className="text-[15px] font-semibold text-foreground">
          {t('cvBriefing.matching')}
        </p>
        <p className="max-w-xs text-[12px] leading-relaxed text-muted">
          {t('cvBriefing.matchingHint')}
        </p>
      </div>

      {showRealProgress ? (
        <>
          {/* Real progress bar */}
          <div className="w-full max-w-md">
            <div className="mb-1 flex justify-between text-[12px] text-muted">
              <span>{progress.message ?? t('cvBriefing.processing')}</span>
              <span>{Math.round(progress.progress)}%</span>
            </div>
            <div className="h-2 w-full overflow-hidden rounded-full bg-border">
              <div
                className="h-2 rounded-full bg-accent transition-all duration-300 ease-out"
                style={{ width: `${Math.min(100, progress.progress)}%` }}
              />
            </div>
          </div>
        </>
      ) : (
        <>
          {/* Fallback stage stepper */}
          <ol className="w-full max-w-sm space-y-2.5">
            {STAGES.map((stage, i) => {
              const done = i < stageIdx;
              const active = i === stageIdx;
              return (
                <li key={stage.key} className="flex items-center gap-3">
                  <span
                    className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[10px] font-semibold transition-colors ${
                      done
                        ? 'bg-accent text-white'
                        : active
                          ? 'border-2 border-accent bg-accent/10 text-accent'
                          : 'border border-border bg-surface-raised text-muted'
                    }`}
                  >
                    {done ? (
                      <Check size={10} weight="bold" aria-hidden />
                    ) : (
                      <span>{i + 1}</span>
                    )}
                  </span>
                  <span
                    className={`text-[13px] transition-colors ${
                      done
                        ? 'text-muted line-through decoration-muted/40'
                        : active
                          ? 'font-medium text-foreground'
                          : 'text-muted'
                    }`}
                  >
                    {t(`cvBriefing.${stage.key}` as 'cvBriefing.aiStage1')}
                  </span>
                  {active && (
                    <span className="ml-auto flex h-3 w-3 shrink-0 items-center justify-center">
                      <span className="h-2 w-2 animate-ping rounded-full bg-accent/60" />
                    </span>
                  )}
                </li>
              );
            })}
          </ol>
        </>
      )}

      {/* Disclaimer */}
      <p className="max-w-xs text-center text-[11px] text-muted/70">
        {t('cvBriefing.aiNote')}
      </p>
    </div>
  );
}

/**
 * HR JD briefing workspace — compare CV to campaign JD with evidence.
 * No hire scores, no layout grading, no standalone CV analysis UX.
 */
export default function CvAnalysisPage() {
  const params = useParams();
  const router = useRouter();
  const id = params.id as string;
  const { t, locale } = useI18n();

  const {
    matchResult,
    isLoading: matchLoading,
    error: matchError,
    matchAgainstCampaign,
    fetchMatchResult,
    clearMatch,
  } = useJdMatchStore();

  const [campaignId, setCampaignId] = useState<string | null>(null);
  const [campaignTitle, setCampaignTitle] = useState<string | null>(null);
  const [jdText, setJdText] = useState<string | null>(null);
  const [hasJd, setHasJd] = useState(false);
  const [contextLoading, setContextLoading] = useState(true);
  const [contextError, setContextError] = useState<string | null>(null);
  const [activeSkill, setActiveSkill] = useState<string | null>(null);
  const [activeEvidence, setActiveEvidence] = useState<string | null>(null);
  const startedRef = useRef(false);
  const matchedLocaleRef = useRef<string | null>(null);
  const localeRef = useRef(locale);

  useEffect(() => {
    localeRef.current = locale;
  }, [locale]);

  const bootstrap = useCallback(
    async (opts?: { forceRematch?: boolean }) => {
      if (!id) return;
      setContextLoading(true);
      setContextError(null);
      clearMatch();
      startedRef.current = false;
      matchedLocaleRef.current = null;

      try {
        const ctxRes = await apiFetch(`/cv/${id}/campaign-context`);
        if (!ctxRes.ok) {
          const body = await ctxRes.json().catch(() => ({}));
          throw new Error(body.message || t('cvBriefing.contextLoadFailed'));
        }
        const ctx = await ctxRes.json();
        setHasJd(Boolean(ctx.has_jd));
        setCampaignId(ctx.campaign_id ?? null);
        setCampaignTitle(ctx.campaign_title ?? null);
        setJdText(typeof ctx.jd_text === 'string' ? ctx.jd_text : null);

        await fetchMatchResult(id);

        if (ctx.has_jd) {
          startedRef.current = true;
          const lang = localeRef.current;
          const existing = useJdMatchStore.getState().matchResult;
          const canReuse =
            !opts?.forceRematch && isUsableCachedJdMatch(existing, lang);
          if (!canReuse) {
            // Pass UI locale so LLM summary/evidence match the briefing language.
            await matchAgainstCampaign(id, lang);
          }
          matchedLocaleRef.current = lang;
        }
      } catch (e) {
        setContextError(
          e instanceof Error ? e.message : t('cvBriefing.loadFailed'),
        );
      } finally {
        setContextLoading(false);
      }
    },
    [id, clearMatch, fetchMatchResult, matchAgainstCampaign, t],
  );

  useEffect(() => {
    void bootstrap();
  }, [bootstrap]);

  // Re-run match when UI locale changes (incl. post-hydration VI from localStorage).
  useEffect(() => {
    if (!id || !hasJd || contextLoading) return;
    if (!startedRef.current) return;
    if (matchedLocaleRef.current === locale) return;
    matchedLocaleRef.current = locale;
    void matchAgainstCampaign(id, locale);
  }, [locale, id, hasJd, contextLoading, matchAgainstCampaign]);

  const loading = contextLoading || matchLoading;

  if (contextError) {
    return (
      <div className="mx-auto max-w-lg py-16 text-center">
        <div
          role="alert"
          className="rounded-lg border border-destructive/20 bg-destructive/5 p-6"
        >
          <div className="flex items-center justify-center gap-2">
            <XCircle size={18} className="text-destructive" weight="fill" />
            <span className="text-sm font-medium text-destructive">
              {contextError}
            </span>
          </div>
          <button
            type="button"
            onClick={() => router.back()}
            className="mt-4 text-sm text-accent hover:underline"
          >
            ← {t('common.back')}
          </button>
        </div>
      </div>
    );
  }

  if (!hasJd && !contextLoading) {
    return (
      <div className="space-y-4">
        <BackLink />
        <div className="rounded-xl border border-border bg-surface p-8 text-center">
          <Warning size={28} className="mx-auto text-warning" weight="fill" />
          <h1 className="mt-3 text-lg font-semibold text-foreground">
            {t('cvBriefing.needJdTitle')}
          </h1>
          <p className="mx-auto mt-2 max-w-md text-sm text-muted">
            {t('cvBriefing.needJdBody')}
          </p>
          {campaignId ? (
            <Link
              href={`/jobs/${campaignId}`}
              className="btn btn-primary mt-5 inline-flex"
            >
              {t('cvBriefing.openCampaign')}
            </Link>
          ) : (
            <Link href="/jobs" className="btn btn-primary mt-5 inline-flex">
              {t('nav.campaigns')}
            </Link>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <BackLink />

      {loading && !matchResult ? (
        <AiProgressPanel fileId={id} />
      ) : matchError && !matchResult ? (
        <div
          role="alert"
          className="rounded-xl border border-destructive/20 bg-destructive/5 p-5 text-sm text-destructive"
        >
          {matchError}
          <button
            type="button"
            className="ml-3 text-accent hover:underline"
            onClick={() => void bootstrap({ forceRematch: true })}
          >
            {t('common.retry')}
          </button>
        </div>
      ) : matchResult ? (
        <div className="grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,1.15fr)_minmax(22rem,0.85fr)] xl:items-start">
          <div className="min-w-0">
            <JdBriefingPanel
              result={matchResult}
              campaignId={campaignId}
              campaignTitle={campaignTitle}
              jdSnippet={jdText}
              activeSkill={activeSkill}
              matching={loading}
              onRetry={() => void bootstrap({ forceRematch: true })}
              onFocusSkill={(skillName, evidence) => {
                setActiveSkill(skillName);
                setActiveEvidence(evidence?.trim() || null);
              }}
            />
          </div>
          <div className="h-[min(70vh,42rem)] xl:sticky xl:top-4 xl:h-[calc(100dvh-5.5rem)]">
            <CvSidePreview
              fileId={id}
              highlightTerms={(matchResult.skill_details ?? [])
                .filter((s) => s.status === 'matched' || s.status === 'thin')
                .map((s) => s.skill_name)}
              activeTerm={activeSkill}
              activeEvidence={activeEvidence}
            />
          </div>
        </div>
      ) : null}
    </div>
  );
}

function BackLink() {
  const router = useRouter();
  const { t } = useI18n();
  return (
    <button
      type="button"
      onClick={() => router.back()}
      className="inline-flex items-center gap-1.5 text-[13px] text-accent hover:underline"
    >
      <ArrowLeft size={14} weight="bold" /> {t('common.back')}
    </button>
  );
}