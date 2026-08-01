'use client';

import type { TFunction } from '@/lib/i18n';
import { questionScoreSeries, readExecutiveSummary } from '@/lib/report-model';
import type { SessionDetail } from '@/types/report';
import {
  BulletList,
  EmptyNote,
  Eyebrow,
  Notice,
  Pill,
  ScoreBarChart,
  SectionTitle,
} from './primitives';

interface Props {
  t: TFunction;
  session: SessionDetail | null;
  reviewCount: number;
  questionCount: number;
}

/**
 * Tier 1 of the report: the written verdict, then the numbers behind it.
 * Everything here comes from the stored session summary, so when evaluation has
 * not landed yet the section says so instead of rendering zeros.
 */
export function TabOverview({ t, session, reviewCount, questionCount }: Props) {
  const summary = readExecutiveSummary(session);
  const scores = questionScoreSeries(session);

  const blocks: { title: string; items: string[]; tone: 'good' | 'fair' | 'neutral' }[] = [
    { title: t('review.sessionStrengths'), items: summary.strengths, tone: 'good' },
    {
      title: t('review.sessionAreasForImprovement'),
      items: summary.improvements,
      tone: 'fair',
    },
    {
      title: t('review.sessionRecommendations'),
      items: summary.recommendations,
      tone: 'neutral',
    },
  ];
  const hasBlocks = blocks.some((block) => block.items.length > 0);

  return (
    <div className="space-y-8">
      {reviewCount > 0 && (
        <Notice>
          {t('review.reviewBanner', {
            count: reviewCount,
            total: questionCount,
          })}
        </Notice>
      )}

      <section>
        <div className="flex flex-wrap items-baseline justify-between gap-3">
          <SectionTitle>{t('review.executiveSummary')}</SectionTitle>
          <div className="flex flex-wrap items-center gap-2">
            {summary.rating && (
              <Pill tone={summary.tone}>
                {t('review.performanceRating')}: {summary.rating}
              </Pill>
            )}
            {summary.needsReview && (
              <Pill tone="fair">{t('review.needsHumanReview')}</Pill>
            )}
          </div>
        </div>

        {summary.text ? (
          <p className="mt-3 text-[14px] leading-relaxed text-foreground">
            {summary.text}
          </p>
        ) : (
          <p className="mt-3 text-sm text-muted">{t('review.summaryPending')}</p>
        )}

        {hasBlocks && (
          <div className="mt-5 grid grid-cols-1 gap-6 border-t border-border pt-5 sm:grid-cols-3">
            {blocks.map((block) => (
              <div key={block.title}>
                <Eyebrow>{block.title}</Eyebrow>
                <div className="mt-2.5">
                  {block.items.length > 0 ? (
                    <BulletList items={block.items} tone={block.tone} />
                  ) : (
                    <p className="text-[13px] text-muted">—</p>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="border-t border-border pt-8">
        <div className="flex flex-wrap items-baseline justify-between gap-3">
          <SectionTitle>{t('review.scoreByQuestion')}</SectionTitle>
          {session?.overall_score != null && (
            <span className="font-report-mono text-xs tabular-nums text-muted">
              {t('review.overallScore')} {Number(session.overall_score).toFixed(1)}/10
            </span>
          )}
        </div>
        <p className="mt-1.5 text-xs text-muted">{t('review.scoreByQuestionHint')}</p>
        <div className="mt-4">
          <ScoreBarChart
            data={scores}
            emptyLabel={t('review.scoresPending')}
          />
        </div>
        {scores.some((s) => s.needsReview) && (
          <p className="mt-3 text-xs text-muted">
            {t('review.scoreReviewHint')}
          </p>
        )}
      </section>

      {!session && (
        <EmptyNote>{t('review.noSession')}</EmptyNote>
      )}

      {session?.overall_score == null && session != null && (
        <p className="text-xs text-muted">
          {t('review.overallScorePending', {
            status: session.status,
          })}
        </p>
      )}

      {/* Score scale is only meaningful with the tone thresholds spelled out. */}
      <div className="flex flex-wrap items-center gap-4 border-t border-border pt-5">
        <Eyebrow>{t('review.scoreLegend')}</Eyebrow>
        {(['poor', 'fair', 'good'] as const).map((tone) => (
          <span key={tone} className="flex items-center gap-1.5 text-xs text-muted">
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                tone === 'poor'
                  ? 'bg-destructive'
                  : tone === 'fair'
                    ? 'bg-warning'
                    : 'bg-success'
              }`}
              aria-hidden
            />
            {t(`review.scoreLegend.${tone}` as 'review.scoreLegend.poor')}
          </span>
        ))}
      </div>
    </div>
  );
}
