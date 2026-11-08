'use client';

import { useEffect, useRef, useState } from 'react';
import { useParams } from 'next/navigation';
import { Printer } from '@phosphor-icons/react';
import { Button } from '@/components/ui/button';
import { loadReportPrintBundle, translateReportTexts } from '@/features/reports/api';
import { translateSessionReport } from '@/lib/report-translate';
import { useI18n } from '@/lib/i18n';
import { fitBandTone, fitLevel } from '@/lib/report-model';
import {
  reportPrintBriefing,
  reportPrintCoverageItems,
  reportPrintSummaryText,
  type ReportPrintBundle,
} from '@/lib/report-print-data';
import type { SkillAssessment } from '@/types/cv-analysis';
import {
  ReportPrintProctoringSection,
  ReportPrintTranscriptSection,
  buildReportPrintProctoringSummary,
  buildReportPrintTranscript,
  questionLabel,
  reportPrintDurationLabel,
} from './report-print-proctoring';
import { ReportPrintCvFitSection } from './report-print-cv-fit';

const REVIEW_FLAG = '[needs_human_review]';

function hasReviewFlag(value: unknown): boolean {
  if (value === true) return true;
  if (typeof value === 'string') return value.includes(REVIEW_FLAG);
  return false;
}

function stripReviewFlag(text: string): string {
  return text.replace(/\n?\[needs_human_review\]/gi, '').trim();
}

function ratingTone(rating: string): 'poor' | 'fair' | 'good' | 'neutral' {
  const r = rating.toLowerCase();
  if (/(poor|weak|fail|low)/.test(r)) return 'poor';
  if (/(fair|average|mixed|partial)/.test(r)) return 'fair';
  if (/(good|strong|excellent|great|pass)/.test(r)) return 'good';
  return 'neutral';
}

function printWhenReady() {
  // Printing before web fonts load falls back to a system font without
  // Vietnamese glyphs, so wait for them (and one frame for layout).
  void document.fonts.ready.then(() => {
    requestAnimationFrame(() => window.print());
  });
}

/**
 * Print view of one HR report. The browser's own print dialog turns it into a
 * PDF ("Save as PDF"), so no server-side renderer is involved. Data loads with
 * the viewer's session cookies; the API enforces report access as usual.
 */
export default function ReportPrintPage() {
  const { sessionId } = useParams<{ sessionId: string }>();
  const { t, locale } = useI18n();
  const [bundle, setBundle] = useState<ReportPrintBundle | null>(null);
  const printed = useRef(false);

  useEffect(() => {
    let active = true;
    void (async () => {
      const result = await loadReportPrintBundle(sessionId);
      if (result.session) {
        // Same rule as the on-screen report: AI analysis in the viewer's language.
        result.session = (await translateSessionReport(
          result.session as never,
          locale === 'vi' ? 'vi' : 'en',
          translateReportTexts,
        )) as never;
      }
      if (active) setBundle(result);
    })();
    return () => {
      active = false;
    };
  }, [sessionId, locale]);

  useEffect(() => {
    if (!bundle?.session || printed.current) return;
    printed.current = true;
    printWhenReady();
  }, [bundle]);

  if (!bundle) {
    return (
      <p className="p-8 text-sm text-gray-500" role="status">
        {t('common.loading')}
      </p>
    );
  }

  const session = bundle.session;
  const summaryRaw = reportPrintSummaryText(session?.summary);
  const summaryText = stripReviewFlag(summaryRaw);
  const sessionNeedsReview =
    hasReviewFlag(summaryRaw) ||
    hasReviewFlag(session?.summary?.needs_human_review);
  const briefing = reportPrintBriefing(bundle.cv);
  const coverage = reportPrintCoverageItems(session);
  const proctoring = buildReportPrintProctoringSummary(bundle, t);
  const transcript = buildReportPrintTranscript(bundle, t);
  const duration = reportPrintDurationLabel(bundle);

  const summaryObj = (session?.summary ?? {}) as Record<string, unknown>;
  const rating = String(
    summaryObj.performanceRating ??
      summaryObj.performance_rating ??
      summaryObj.performanceRatingText ??
      '',
  );
  // Fit with the campaign's JD, shown as a level: the stored value is not a
  // measure of the candidate's ability.
  const fit = fitLevel(session?.overall_score);
  const tone = fit ? fitBandTone(fit) : ratingTone(rating);
  const strengths = Array.isArray(summaryObj.strengths)
    ? (summaryObj.strengths as unknown[]).slice(0, 5)
    : [];
  const areas = Array.isArray(
    summaryObj.areasForImprovement ?? summaryObj.areas_for_improvement,
  )
    ? (
        (summaryObj.areasForImprovement ??
          summaryObj.areas_for_improvement) as unknown[]
      ).slice(0, 5)
    : [];
  const recs = Array.isArray(
    summaryObj.recommendations ?? summaryObj.recommendations_list,
  )
    ? (
        (summaryObj.recommendations ??
          summaryObj.recommendations_list) as unknown[]
      ).slice(0, 4)
    : [];

  const skillRows: { name: string; bucket: string }[] = [];
  const skills = bundle.cv?.skills_analysis;
  if (skills) {
    const push = (list: SkillAssessment[] | undefined, bucket: string) => {
      for (const s of list ?? []) {
        skillRows.push({ name: s.skill_name, bucket });
      }
    };
    push(skills.well_evidenced, 'well-evidenced');
    push(skills.implicit, 'implicit');
    push(skills.unsupported, 'unsupported');
  }

  const scoreColor =
    tone === 'poor'
      ? '#dc2626'
      : tone === 'fair'
        ? '#d97706'
        : tone === 'good'
          ? '#059669'
          : '#111827';

  return (
    <div className="min-h-dvh bg-white text-black print:min-h-0">
      <style>{`
        @page {
          size: A4;
          margin: 12mm;
        }
        @media print {
          html,
          body {
            background: #fff !important;
          }
          .qa-block {
            break-inside: avoid;
            page-break-inside: avoid;
          }
          .review-badge {
            print-color-adjust: exact;
            -webkit-print-color-adjust: exact;
          }
        }
      `}</style>

      <div className="sticky top-0 z-10 border-b border-gray-200 bg-white/95 backdrop-blur print:hidden">
        <div className="mx-auto flex max-w-3xl flex-wrap items-center justify-between gap-3 px-8 py-3">
          <p className="text-xs text-gray-600">{t('reportPrint.hint')}</p>
          <Button
            size="sm"
            onClick={() => window.print()}
            disabled={!session}
            leftIcon={<Printer size={13} aria-hidden />}
          >
            {t('reportPrint.print')}
          </Button>
        </div>
      </div>

      <div className="mx-auto max-w-3xl p-8 print:max-w-none print:p-0">
        <header className="border-b border-gray-200 pb-4">
          <h1 className="text-xl font-semibold tracking-tight">
            {t('reportPrint.title')}
          </h1>
          <p className="mt-1 text-xs text-gray-500">
            <span>{t('reportPrint.session', { id: sessionId })}</span>
            {duration && (
              <span className="ml-4">
                {t('reportPrint.duration', { duration })}
              </span>
            )}
          </p>
        </header>

        {bundle.error && (
          <p className="mt-4 text-sm text-red-600" role="alert">
            {t('review.loadFailed')} {bundle.error}
          </p>
        )}

        {session && (
          <>
            {/* Executive summary */}
            <section className="mt-6">
              <div className="flex items-start justify-between gap-4">
                <div>
                  <h2 className="text-xs font-semibold uppercase tracking-wide text-gray-500">
                    {t('reportPrint.executiveSummary')}
                  </h2>
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    {sessionNeedsReview && (
                      <span className="review-badge inline-block rounded border-2 border-amber-600 bg-amber-50 px-2 py-0.5 text-xs font-bold text-amber-800">
                        {t('review.needsHumanReview')}
                      </span>
                    )}
                    {fit ? (
                      <span
                        className="inline-block rounded border px-2 py-0.5 text-xs font-medium"
                        style={{
                          borderColor: scoreColor,
                          color: scoreColor,
                          backgroundColor: `${scoreColor}14`,
                        }}
                      >
                        {t('fit.title')}: {t(`fit.level.${fit}`)}
                      </span>
                    ) : null}
                  </div>
                </div>
                <div className="text-right">
                  <div className="text-xs text-gray-500">{t('fit.title')}</div>
                  <div
                    className="text-xl font-bold"
                    style={{ color: scoreColor }}
                  >
                    {fit ? t(`fit.level.${fit}`) : '-'}
                  </div>
                </div>
              </div>

              {summaryText && (
                <p className="mt-3 text-sm leading-relaxed text-gray-800">
                  {summaryText}
                </p>
              )}

              {(strengths.length > 0 || areas.length > 0 || recs.length > 0) && (
                <div className="mt-4 grid grid-cols-3 gap-3 text-sm">
                  {strengths.length > 0 && (
                    <div>
                      <div className="text-xs font-semibold uppercase tracking-wide text-gray-500">
                        {t('reportPrint.strengths')}
                      </div>
                      <ul className="mt-1 list-disc space-y-0.5 pl-4 text-gray-800">
                        {strengths.map((item, i) => (
                          <li key={i}>{String(item)}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {areas.length > 0 && (
                    <div>
                      <div className="text-xs font-semibold uppercase tracking-wide text-gray-500">
                        {t('reportPrint.areasForImprovement')}
                      </div>
                      <ul className="mt-1 list-disc space-y-0.5 pl-4 text-gray-800">
                        {areas.map((item, i) => (
                          <li key={i}>{String(item)}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {recs.length > 0 && (
                    <div>
                      <div className="text-xs font-semibold uppercase tracking-wide text-gray-500">
                        {t('reportPrint.recommendations')}
                      </div>
                      <ul className="mt-1 list-disc space-y-0.5 pl-4 text-gray-800">
                        {recs.map((item, i) => (
                          <li key={i}>{String(item)}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              )}
            </section>

            {coverage.length > 0 && (
              <section className="mt-8">
                <h2 className="text-xs font-semibold uppercase tracking-wide text-gray-500">
                  {t('review.coverageMatrix')}
                </h2>
                <ul className="mt-3 space-y-2 text-sm">
                  {coverage.map((item, index) => {
                    const assigned = item.assigned_question_index ?? 0;
                    const source = item.source_question_index ?? 0;
                    const cross = source > 0 && assigned > 0 && source !== assigned;
                    const status = String(item.status || 'missing');
                    const statusKey = `review.coverage.${status}`;
                    const statusLabel = t(statusKey);
                    return (
                      <li
                        key={`${assigned}-${item.concept}-${index}`}
                        className="border-b border-gray-100 pb-2"
                      >
                        <div className="flex flex-wrap items-baseline gap-2">
                          <span className="font-medium text-gray-900">
                            {item.concept}
                          </span>
                          <span className="text-xs uppercase tracking-wide text-gray-500">
                            {statusLabel === statusKey ? status : statusLabel}
                          </span>
                          {assigned > 0 && (
                            <span className="text-xs text-gray-500">
                              Q{assigned}
                            </span>
                          )}
                          {cross && (
                            <span className="text-xs text-gray-600">
                              {t('reportPrint.extractedFrom', { source })}
                            </span>
                          )}
                        </div>
                        {item.quote ? (
                          <p className="mt-1 text-xs italic text-gray-600">
                            “{item.quote}”
                          </p>
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
              </section>
            )}

            {/* Q&A cards */}
            <section className="mt-8">
              <h2 className="text-xs font-semibold uppercase tracking-wide text-gray-500">
                {t('reportPrint.qaAnalysis')}
              </h2>
              <div className="mt-3 space-y-3">
                {session.questions.map((qa) => {
                  const answerSummary = qa.answer_summary
                    ? stripReviewFlag(qa.answer_summary)
                    : null;
                  const needsReview =
                    hasReviewFlag(qa.answer_summary) ||
                    hasReviewFlag(qa.semantic_match?.needs_human_review);

                  return (
                    <div
                      key={qa.question_index}
                      className="qa-block rounded-md border border-gray-200 bg-gray-50 p-4"
                    >
                      <div className="flex items-start justify-between gap-3">
                        <p className="text-sm font-semibold text-gray-900">
                          {questionLabel(t, qa.question_index)}. {qa.question_text}
                        </p>
                        <div className="flex shrink-0 flex-col items-end gap-1">
                          {fitLevel(qa.score) && (
                            <span className="text-sm font-bold">
                              {t(`fit.level.${fitLevel(qa.score)!}`)}
                            </span>
                          )}
                          {needsReview && (
                            <span className="review-badge inline-block rounded border-2 border-amber-600 bg-amber-50 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-amber-800">
                              {t('review.needsHumanReview')}
                            </span>
                          )}
                        </div>
                      </div>

                      {answerSummary && (
                        <p className="mt-2 text-sm text-gray-700">
                          {answerSummary}
                        </p>
                      )}

                      {qa.expected_answer_fit && (
                        <p className="mt-2 inline-block rounded border border-gray-300 bg-white px-2 py-0.5 text-xs text-gray-600">
                          {t('reportPrint.fit')}{' '}
                          <span className="font-medium">
                            {qa.expected_answer_fit.replace(/_/g, ' ')}
                          </span>
                        </p>
                      )}

                      {typeof qa.semantic_match?.hr_notes === 'string' &&
                        qa.semantic_match.hr_notes && (
                          <p className="mt-2 text-sm text-gray-800">
                            {qa.semantic_match.hr_notes}
                          </p>
                        )}
                    </div>
                  );
                })}
              </div>
            </section>

            <ReportPrintCvFitSection
              jdMatch={bundle.jdMatch}
              briefing={briefing}
              skillRows={skillRows}
              t={t}
            />

            {(bundle.integrity || bundle.media) && (
              <ReportPrintProctoringSection summary={proctoring} t={t} />
            )}

            <ReportPrintTranscriptSection entries={transcript} t={t} />
          </>
        )}
      </div>
    </div>
  );
}
