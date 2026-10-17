'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { Skeleton } from '@/components/ui/skeleton';
import { useReportsQuery } from '@/hooks/queries/use-reports';
import { CandidateReviewContent } from '@/app/(authenticated)/(hr)/jobs/[id]/candidates/[candidateId]/review/page';

/** Canonical HR report URL; the report itself remains one shared UI. */
export default function ReportDetailPage() {
  const { sessionId } = useParams<{ sessionId: string }>();
  const reportsQuery = useReportsQuery();
  const report = reportsQuery.data?.find((item) => item.session_id === sessionId);

  if (reportsQuery.isPending) return <div className="space-y-4"><Skeleton className="h-12 w-full" /><Skeleton className="h-72 w-full" /></div>;
  if (!report) return <p className="text-[13px] text-muted">Report not found. <Link href="/reports" className="text-accent hover:underline">Back to reports</Link></p>;
  return <CandidateReviewContent campaignId={report.campaign_id} candidateId={report.candidate_id} backHref="/reports" />;
}
