'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { ArrowLeft, Spinner, Warning, XCircle } from '@phosphor-icons/react';
import { useI18n } from '@/lib/i18n';
import { apiFetch } from '@/lib/api-client';
import {
  isUsableCachedJdMatch,
  useJdMatchStore,
} from '@/stores/jd-match-store';
import { JdBriefingPanel } from '@/components/jd-briefing-panel';
import { CvSidePreview } from '@/components/cv-side-preview';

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
  localeRef.current = locale;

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
              href={`/campaigns/${campaignId}`}
              className="btn btn-primary mt-5 inline-flex"
            >
              {t('cvBriefing.openCampaign')}
            </Link>
          ) : (
            <Link href="/campaigns" className="btn btn-primary mt-5 inline-flex">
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
        <div className="flex min-h-[40vh] flex-col items-center justify-center gap-3 rounded-xl border border-border bg-surface">
          <Spinner size={28} className="animate-spin text-accent" />
          <p className="text-sm font-medium text-foreground">
            {t('cvBriefing.matching')}
          </p>
          <p className="text-xs text-muted">{t('cvBriefing.matchingHint')}</p>
        </div>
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
