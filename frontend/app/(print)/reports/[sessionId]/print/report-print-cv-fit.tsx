import type { TFunction } from '@/lib/i18n';
import type { JdMatchResult } from '@/types/jd-match';
import type { reportPrintBriefing } from '@/lib/report-print-data';

type Briefing = ReturnType<typeof reportPrintBriefing>;

const BUCKET_LABEL_KEY: Record<string, string> = {
  'well-evidenced': 'review.skillWellEvidenced',
  implicit: 'review.skillImplicit',
  unsupported: 'review.skillUnsupported',
};

/** CV / JD fit section of the print view (split out of page.tsx to keep it < 500 lines). */
export function ReportPrintCvFitSection({
  jdMatch,
  briefing,
  skillRows,
  t,
}: {
  jdMatch: JdMatchResult | null;
  briefing: Briefing;
  skillRows: { name: string; bucket: string }[];
  t: TFunction;
}) {
  return (
    <>
          {(jdMatch || briefing) && (
            <section className="mt-8">
              <h2 className="text-xs font-semibold uppercase tracking-wide text-gray-500">
                {t('reportPrint.cvJdFit')}
              </h2>
              {jdMatch ? (
                <>
                  <div className="mt-2 flex flex-wrap gap-2 text-sm">
                    {jdMatch.overall_score != null && (
                      <span className="rounded border border-gray-300 bg-gray-50 px-2 py-0.5 text-xs font-medium">
                        {t('reportPrint.matchScore', {
                          score: Math.round(typeof jdMatch.overall_score === 'object' ? jdMatch.overall_score.score : jdMatch.overall_score),
                        })}
                      </span>
                    )}
                    {jdMatch.level_match && (
                      <span className="rounded border border-blue-300 bg-blue-50 px-2 py-0.5 text-xs font-medium text-blue-800">
                        {t('reportPrint.level', {
                          detected: jdMatch.level_match.detected_level || t('reportPrint.levelDetected'),
                          expected: jdMatch.level_match.expected_level || 'JD',
                        })}
                      </span>
                    )}
                  </div>

                  {/* Skills from JD Match */}
                  {(jdMatch.skill_details ?? []).length > 0 && (
                    <table className="mt-4 w-full border-collapse text-sm">
                      <thead>
                        <tr className="border-b border-gray-300 bg-gray-100 text-left text-xs uppercase tracking-wide text-gray-500">
                          <th className="px-3 py-2 font-medium">{t('review.skillName')}</th>
                          <th className="px-3 py-2 font-medium">{t('reportPrint.status')}</th>
                          <th className="px-3 py-2 font-medium">{t('reportPrint.evidenceNote')}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {(jdMatch.skill_details ?? []).slice(0, 15).map((s) => (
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
                  {(jdMatch.critical_gaps ?? []).length > 0 && (
                    <div className="mt-3">
                      <div className="text-xs font-semibold uppercase tracking-wide text-gray-500">
                        {t('reportPrint.criticalGaps')}
                      </div>
                      <div className="mt-1.5 flex flex-wrap gap-1.5">
                        {jdMatch.critical_gaps.slice(0, 6).map((g, i) => (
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
                        {t('reportPrint.fitScore', { score: briefing.fit_score })}
                      </span>
                    )}
                    {briefing.hire_recommendation && (
                      <span className="rounded border border-teal-300 bg-teal-50 px-2 py-0.5 text-xs font-medium text-teal-800">
                        {t('reportPrint.decision', { decision: briefing.hire_recommendation })}
                      </span>
                    )}
                  </div>

                  {skillRows.length > 0 && (
                    <table className="mt-4 w-full border-collapse text-sm">
                      <thead>
                        <tr className="border-b border-gray-300 bg-gray-100 text-left text-xs uppercase tracking-wide text-gray-500">
                          <th className="px-3 py-2 font-medium">{t('review.skillName')}</th>
                          <th className="px-3 py-2 font-medium">{t('review.skillEvidence')}</th>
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
                                {BUCKET_LABEL_KEY[row.bucket] ? t(BUCKET_LABEL_KEY[row.bucket]) : row.bucket}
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
                        {t('reportPrint.strengths')}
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
                        {t('review.jdGaps')}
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
    </>
  );
}
