import { headers } from 'next/headers';
import {
  loadPdfReportBundle,
  pdfBriefing,
  pdfCoverageItems,
  pdfSummaryText,
} from '@/lib/pdf-report-data';
import type { SkillAssessment } from '@/types/cv-analysis';

export const dynamic = 'force-dynamic';

type PageProps = {
  params: Promise<{ sessionId: string }>;
};

/** Read the bare JWT Puppeteer sends via Authorization — never from the URL. */
async function authTokenFromRequest(): Promise<string | null> {
  const headerStore = await headers();
  const raw = headerStore.get('authorization');
  if (!raw) return null;
  const match = /^Bearer\s+(.+)$/i.exec(raw.trim());
  return match?.[1]?.trim() || null;
}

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

/**
 * Print-only SSR template for Puppeteer PDF export.
 * Data is loaded on the Next.js server via Docker-internal API
 * (API_INTERNAL_URL) — no client-side fetch → no CORS.
 * Auth: Authorization header from Puppeteer (not query-string JWT).
 */
export default async function PdfTemplatePage({ params }: PageProps) {
  const { sessionId } = await params;
  const authToken = await authTokenFromRequest();
  const bundle = await loadPdfReportBundle(sessionId, authToken);

  const session = bundle.session;
  const summaryRaw = pdfSummaryText(session?.summary);
  const summaryText = stripReviewFlag(summaryRaw);
  const sessionNeedsReview =
    hasReviewFlag(summaryRaw) ||
    hasReviewFlag(session?.summary?.needs_human_review);
  const briefing = pdfBriefing(bundle.cv);
  const coverage = pdfCoverageItems(session);

  const summaryObj = (session?.summary ?? {}) as Record<string, unknown>;
  const rating = String(
    summaryObj.performanceRating ??
      summaryObj.performance_rating ??
      summaryObj.performanceRatingText ??
      '',
  );
  const tone = ratingTone(rating);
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
    <div className="mx-auto max-w-3xl bg-white p-8 text-black print:p-0">
      <style>{`
        @media print {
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

      <header className="border-b border-gray-200 pb-4">
        <h1 className="text-xl font-semibold tracking-tight">
          Interview report
        </h1>
        <p className="mt-1 text-xs text-gray-500">Session {sessionId}</p>
      </header>

      {bundle.error && (
        <p className="mt-4 text-sm text-red-600">{bundle.error}</p>
      )}

      {session && (
        <>
          {/* Executive summary */}
          <section className="mt-6">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h2 className="text-xs font-semibold uppercase tracking-wide text-gray-500">
                  Executive summary
                </h2>
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  {sessionNeedsReview && (
                    <span className="review-badge inline-block rounded border-2 border-amber-600 bg-amber-50 px-2 py-0.5 text-xs font-bold text-amber-800">
                      Needs human review
                    </span>
                  )}
                  {rating ? (
                    <span
                      className="inline-block rounded border px-2 py-0.5 text-xs font-medium capitalize"
                      style={{
                        borderColor: scoreColor,
                        color: scoreColor,
                        backgroundColor: `${scoreColor}14`,
                      }}
                    >
                      Rating: {rating}
                    </span>
                  ) : null}
                </div>
              </div>
              <div className="text-right">
                <div className="text-xs text-gray-500">Overall score</div>
                <div
                  className="text-2xl font-bold tabular-nums"
                  style={{ color: scoreColor }}
                >
                  {session.overall_score != null
                    ? Number(session.overall_score).toFixed(1)
                    : '-'}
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
                      Strengths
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
                      Areas for improvement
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
                      Recommendations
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
                Coverage matrix
              </h2>
              <ul className="mt-3 space-y-2 text-sm">
                {coverage.map((item, index) => {
                  const assigned = item.assigned_question_index ?? 0;
                  const source = item.source_question_index ?? 0;
                  const cross = source > 0 && assigned > 0 && source !== assigned;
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
                          {String(item.status || 'missing')}
                        </span>
                        {assigned > 0 && (
                          <span className="text-xs text-gray-500">
                            Q{assigned}
                          </span>
                        )}
                        {cross && (
                          <span className="text-xs text-gray-600">
                            Extracted from Q{source}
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
              Q&amp;A analysis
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
                        {qa.question_index > 0
                          ? `Q${qa.question_index}`
                          : 'Greeting'}
                        . {qa.question_text}
                      </p>
                      <div className="flex shrink-0 flex-col items-end gap-1">
                        {qa.score != null && (
                          <span className="text-sm font-bold tabular-nums">
                            {Number(qa.score).toFixed(1)}
                          </span>
                        )}
                        {needsReview && (
                          <span className="review-badge inline-block rounded border-2 border-amber-600 bg-amber-50 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-amber-800">
                            Needs human review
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
                        Fit:{' '}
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

          {/* CV / JD Fit */}
          {(bundle.jdMatch || briefing) && (
            <section className="mt-8">
              <h2 className="text-xs font-semibold uppercase tracking-wide text-gray-500">
                CV / JD fit
              </h2>
              {bundle.jdMatch ? (
                <>
                  <div className="mt-2 flex flex-wrap gap-2 text-sm">
                    {bundle.jdMatch.overall_score != null && (
                      <span className="rounded border border-gray-300 bg-gray-50 px-2 py-0.5 text-xs font-medium">
                        Match score: {Math.round(typeof bundle.jdMatch.overall_score === 'object' ? bundle.jdMatch.overall_score.score : bundle.jdMatch.overall_score)}%
                      </span>
                    )}
                    {bundle.jdMatch.level_match && (
                      <span className="rounded border border-blue-300 bg-blue-50 px-2 py-0.5 text-xs font-medium text-blue-800">
                        Level: {bundle.jdMatch.level_match.detected_level || 'Detected'} / {bundle.jdMatch.level_match.expected_level || 'JD'}
                      </span>
                    )}
                  </div>

                  {/* Skills from JD Match */}
                  {(bundle.jdMatch.skill_details ?? []).length > 0 && (
                    <table className="mt-4 w-full border-collapse text-sm">
                      <thead>
                        <tr className="border-b border-gray-300 bg-gray-100 text-left text-xs uppercase tracking-wide text-gray-500">
                          <th className="px-3 py-2 font-medium">Skill</th>
                          <th className="px-3 py-2 font-medium">Status</th>
                          <th className="px-3 py-2 font-medium">Evidence / Note</th>
                        </tr>
                      </thead>
                      <tbody>
                        {(bundle.jdMatch.skill_details ?? []).slice(0, 15).map((s) => (
                          <tr
                            key={s.skill_name}
                            className="border-b border-gray-200"
                          >
                            <td className="px-3 py-2 font-medium text-gray-900">{s.skill_name}</td>
                            <td className="px-3 py-2">
                              <span
                                className={`inline-block rounded border px-2 py-0.5 text-xs font-medium ${
                                  s.status === 'matched'
                                    ? 'border-emerald-300 bg-emerald-50 text-emerald-800'
                                    : s.status === 'missing_critical'
                                      ? 'border-red-300 bg-red-50 text-red-800'
                                      : 'border-amber-300 bg-amber-50 text-amber-800'
                                }`}
                              >
                                {s.status.replace(/_/g, ' ')}
                              </span>
                            </td>
                            <td className="px-3 py-2 text-xs text-gray-600">
                              {s.evidence || '-'}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}

                  {/* Critical gaps */}
                  {(bundle.jdMatch.critical_gaps ?? []).length > 0 && (
                    <div className="mt-3">
                      <div className="text-xs font-semibold uppercase tracking-wide text-gray-500">
                        Critical gaps
                      </div>
                      <div className="mt-1.5 flex flex-wrap gap-1.5">
                        {bundle.jdMatch.critical_gaps.slice(0, 6).map((g, i) => (
                          <span
                            key={i}
                            className="rounded border border-red-200 bg-red-50 px-2 py-0.5 text-xs text-red-800"
                          >
                            {g}
                          </span>
                        ))}
                      </div>
                    </div>
                  )}
                </>
              ) : briefing ? (
                <>
                  <div className="mt-2 flex flex-wrap gap-2 text-sm">
                    {briefing.fit_score != null && (
                      <span className="rounded border border-gray-300 bg-gray-50 px-2 py-0.5 text-xs font-medium">
                        Fit score: {briefing.fit_score}
                      </span>
                    )}
                    {briefing.hire_recommendation && (
                      <span className="rounded border border-teal-300 bg-teal-50 px-2 py-0.5 text-xs font-medium text-teal-800">
                        Decision: {briefing.hire_recommendation}
                      </span>
                    )}
                  </div>

                  {skillRows.length > 0 && (
                    <table className="mt-4 w-full border-collapse text-sm">
                      <thead>
                        <tr className="border-b border-gray-300 bg-gray-100 text-left text-xs uppercase tracking-wide text-gray-500">
                          <th className="px-3 py-2 font-medium">Skill</th>
                          <th className="px-3 py-2 font-medium">Evidence</th>
                        </tr>
                      </thead>
                      <tbody>
                        {skillRows.slice(0, 15).map((row) => (
                          <tr
                            key={`${row.bucket}-${row.name}`}
                            className="border-b border-gray-200"
                          >
                            <td className="px-3 py-2">{row.name}</td>
                            <td className="px-3 py-2">
                              <span
                                className={`inline-block rounded border px-2 py-0.5 text-xs font-medium ${
                                  row.bucket === 'well-evidenced'
                                    ? 'border-emerald-300 bg-emerald-50 text-emerald-800'
                                    : row.bucket === 'unsupported'
                                      ? 'border-red-300 bg-red-50 text-red-800'
                                      : 'border-gray-300 bg-gray-50 text-gray-600'
                                }`}
                              >
                                {row.bucket}
                              </span>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}

                  {briefing.top_strengths?.length > 0 && (
                    <div className="mt-4">
                      <div className="text-xs font-semibold uppercase tracking-wide text-gray-500">
                        Strengths
                      </div>
                      <div className="mt-1.5 flex flex-wrap gap-1.5">
                        {briefing.top_strengths.slice(0, 8).map((s, i) => (
                          <span
                            key={i}
                            className="rounded border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-xs text-emerald-800"
                          >
                            {s.claim.replace(/^Well-evidenced skill:\s*/i, '')}
                          </span>
                        ))}
                      </div>
                    </div>
                  )}

                  {briefing.jd_gaps?.length > 0 && (
                    <div className="mt-3">
                      <div className="text-xs font-semibold uppercase tracking-wide text-gray-500">
                        JD gaps
                      </div>
                      <div className="mt-1.5 flex flex-wrap gap-1.5">
                        {briefing.jd_gaps.slice(0, 8).map((g, i) => (
                          <span
                            key={i}
                            className="rounded border border-amber-200 bg-amber-50 px-2 py-0.5 text-xs text-amber-800"
                          >
                            {g.requirement}
                          </span>
                        ))}
                      </div>
                    </div>
                  )}
                </>
              ) : null}
            </section>
          )}

          {bundle.integrity && (
            <section className="mt-8 border-t border-gray-200 pt-4">
              <h2 className="text-xs font-semibold uppercase tracking-wide text-gray-500">
                System status
              </h2>
              <p className="mt-1 text-sm">
                Integrity:{' '}
                <span className="font-medium">
                  {String(bundle.integrity.integrity_tag ?? '-')}
                </span>
                {' · '}
                Trust:{' '}
                {bundle.integrity.final_trust_score != null
                  ? Number(bundle.integrity.final_trust_score).toFixed(2)
                  : '-'}
              </p>
              <p className="mt-1 text-xs text-gray-500">
                Soft audit for HR review, observational only, not automatic
                pass/fail.
              </p>
            </section>
          )}
        </>
      )}

      {/* Present in initial SSR HTML so Puppeteer never waits on client fetch. */}
      <div id="report-ready-to-print" style={{ display: 'none' }} />
    </div>
  );
}
