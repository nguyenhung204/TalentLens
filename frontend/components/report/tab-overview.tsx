'use client';

import type { TFunction } from '@/lib/i18n';
import {
  questionScoreSeries,
  readCoverageItems,
  readExecutiveSummary,
} from '@/lib/report-model';
import type { SessionDetail } from '@/types/report';
import { CoverageMatrix } from './coverage-matrix';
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

export function TabOverview({ t, session, reviewCount, questionCount }: Props) {
  const summary = readExecutiveSummary(session);
  const scores = questionScoreSeries(session);
  const coverage = readCoverageItems(session);

  const blocks: { title: string; items: string[]; tone: 'good' | 'fair' | 'neutral' }[] = [
    { title: t('review.sessionStrengths'), items: summary.strengths, tone: 'good' },
    { title: t('review.sessionAreasForImprovement'), items: summary.improvements, tone: 'fair' },
    { title: t('review.sessionRecommendations'), items: summary.recommendations, tone: 'neutral' },
  ];
  const hasBlocks = blocks.some((block) => block.items.length > 0);

  return (
    <div className="space-y-8">
      {reviewCount > 0 && (
        <Notice>
          {t('review.reviewBanner', { count: reviewCount, total: questionCount })}
        </Notice>
      )}

      {/* Executive summary */}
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
          <p className="mt-3 text-[14px] leading-7 text-foreground">
            {summary.text}
          </p>
        ) : (
          <p className="mt-3 text-[13px] italic text-muted">{t('review.summaryPending')}</p>
        )}

        {hasBlocks && (
          <div className="mt-6 grid grid-cols-1 gap-6 border-t border-border pt-5 sm:grid-cols-3">
            {blocks.map((block) => (
              <div key={block.title}>
                <Eyebrow>{block.title}</Eyebrow>
                <div className="mt-3">
                  {block.items.length > 0 ? (
                    <BulletList items={block.items} tone={block.tone} />
                  ) : (
                    <p className="text-[13px] text-muted">-</p>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Coverage matrix */}
      <section className="border-t border-border pt-8">
        <SectionTitle>{t('review.coverageMatrix')}</SectionTitle>
        <p className="mt-1.5 text-[12px] text-muted">{t('review.coverageMatrixHint')}</p>
        <div className="mt-5">
          <CoverageMatrix t={t} items={coverage} />
        </div>
      </section>

      {/* Score by question */}
      <section className="border-t border-border pt-8">
        <div className="flex flex-wrap items-baseline justify-between gap-3">
          <SectionTitle>{t('review.scoreByQuestion')}</SectionTitle>
          {session?.overall_score != null && (
            <span className="font-report-mono text-[12px] tabular-nums text-muted">
              {t('review.overallScore')} {Number(session.overall_score).toFixed(1)}/10
            </span>
          )}
        </div>
        <p className="mt-1.5 text-[12px] text-muted">{t('review.scoreByQuestionHint')}</p>
        <div className="mt-5">
          <ScoreBarChart data={scores} emptyLabel={t('review.scoresPending')} />
        </div>
        {scores.some((s) => s.needsReview) && (
          <p className="mt-3 text-[12px] text-muted">{t('review.scoreReviewHint')}</p>
        )}

        {/* Score legend — inline below chart */}
        <div className="mt-4 flex flex-wrap items-center gap-4">
          <Eyebrow>{t('review.scoreLegend')}</Eyebrow>
          {(['poor', 'fair', 'good'] as const).map((tone) => (
            <span key={tone} className="flex items-center gap-1.5 text-[12px] text-muted">
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  tone === 'poor' ? 'bg-destructive' : tone === 'fair' ? 'bg-warning' : 'bg-success'
                }`}
                aria-hidden
              />
              {t(`review.scoreLegend.${tone}` as 'review.scoreLegend.poor')}
            </span>
          ))}
        </div>
      </section>

      {!session && <EmptyNote>{t('review.noSession')}</EmptyNote>}

      {session?.overall_score == null && session != null && (
        <p className="text-[12px] italic text-muted">
          {t('review.overallScorePending', { status: session.status })}
        </p>
      )}
    </div>
  );
}
