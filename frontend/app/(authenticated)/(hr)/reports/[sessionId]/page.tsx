'use client';

import { useEffect } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useQueryClient } from '@tanstack/react-query';
import { Skeleton } from '@/components/ui/skeleton';
import { reportKeys, useReportSessionStatusQuery, useReportsQuery } from '@/hooks/queries/use-reports';
import { CandidateReviewContent } from '@/components/report/candidate-review-content';
import { useI18n } from '@/lib/i18n';

/** Session states in which the interview is over and only post-processing remains. */
const FINISHED_STATUSES = new Set(['completed', 'awaiting_media', 'awaiting-media']);

/** Canonical HR report URL; the report itself remains one shared UI. */
export default function ReportDetailPage() {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const { sessionId } = useParams<{ sessionId: string }>();
  const reportsQuery = useReportsQuery();
  const report = reportsQuery.data?.find((item) => item.session_id === sessionId);
  const statusQuery = useReportSessionStatusQuery(sessionId, !reportsQuery.isPending && !report);
  const sessionStatus = statusQuery.data;

  // Each status poll also re-checks the report list so the page opens the report once it is listed.
  useEffect(() => {
    if (statusQuery.dataUpdatedAt) void queryClient.invalidateQueries({ queryKey: reportKeys.all, exact: true });
  }, [statusQuery.dataUpdatedAt, queryClient]);

  if (reportsQuery.isPending) return <div className="space-y-4"><Skeleton className="h-12 w-full" /><Skeleton className="h-72 w-full" /></div>;
  if (!report) {
    const state = statusQuery.isPending ? null : !sessionStatus ? 'missing' : FINISHED_STATUSES.has(sessionStatus) ? 'processing' : 'waiting';
    if (state === null) return <Skeleton className="h-24 w-full" />;
    return (
      <div role="status" className="max-w-xl space-y-1 text-[13px]">
        <p className="font-medium text-ink">{t(`reports.pending.${state}.title`)}</p>
        <p className="text-muted">{t(`reports.pending.${state}.body`)}</p>
        <Link href="/reports" className="text-accent hover:underline">{t('reports.pending.back')}</Link>
      </div>
    );
  }
  return <CandidateReviewContent campaignId={report.campaign_id} candidateId={report.candidate_id} backHref="/reports" />;
}
