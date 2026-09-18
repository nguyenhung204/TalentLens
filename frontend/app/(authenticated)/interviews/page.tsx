'use client';

import Link from 'next/link';
import { VideoCamera } from '@phosphor-icons/react';
import { useI18n } from '@/lib/i18n';
import { useOrgStore } from '@/stores/org-store';
import { useCandidatesQuery } from '@/hooks/queries/use-candidates';
import { Badge, type BadgeVariant } from '@/components/ui/badge';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { Skeleton } from '@/components/ui/skeleton';
import { Button } from '@/components/ui/button';
import { DataTable } from '@/components/data-table';
import type { ColumnDef } from '@tanstack/react-table';
import type { AggregatedCandidate } from '@/features/candidates/types';

function sessionStatusBadgeVariant(status: string): BadgeVariant {
  if (status === 'completed') return 'success';
  if (status === 'in_progress') return 'warning';
  if (status === 'expired') return 'destructive';
  return 'neutral';
}

export default function InterviewsPage() {
  const { t } = useI18n();
  const { currentOrgId } = useOrgStore();
  const candidatesQuery = useCandidatesQuery(currentOrgId);
  const candidates = candidatesQuery.data ?? [];
  const interviewRows = candidates.filter((c) => c.session_id);
  const loading = candidatesQuery.isPending;

  const columns: ColumnDef<AggregatedCandidate, unknown>[] = [
    {
      accessorKey: 'full_name',
      header: t('interviews.colCandidate'),
      cell: ({ row }) => (
        <div className="min-w-[10rem]">
          <div className="text-[13px] font-medium text-foreground">{row.original.full_name}</div>
          <div className="text-[12px] text-muted">{row.original.email}</div>
        </div>
      ),
    },
    {
      accessorKey: 'campaign_title',
      header: t('interviews.colCampaign'),
      cell: ({ row }) => (
        <Link
          href={`/jobs/${row.original.campaign_id}`}
          className="text-[13px] font-medium text-accent hover:underline"
        >
          {row.original.campaign_title}
        </Link>
      ),
    },
    {
      accessorKey: 'status',
      header: t('interviews.colStatus'),
      cell: ({ row }) => (
        <Badge variant={sessionStatusBadgeVariant(row.original.status)} className="capitalize">
          {row.original.status.replace('_', ' ')}
        </Badge>
      ),
    },
    {
      accessorKey: 'session_id',
      header: t('interviews.colSessionId'),
      cell: ({ row }) => (
        <span className="text-[12px] text-muted">
          {row.original.session_id?.substring(0, 8) ?? '-'}
        </span>
      ),
    },
    {
      id: 'actions',
      header: () => <span className="sr-only">{t('interviews.colActions')}</span>,
      enableSorting: false,
      cell: ({ row }) => (
        <div className="flex justify-end gap-2">
          {row.original.status === 'completed' ? (
            <Button asChild size="sm" variant="secondary">
              <Link
                href={`/jobs/${row.original.campaign_id}/candidates/${row.original.candidate_id}/review`}
              >
                {t('interviews.viewReport')}
              </Link>
            </Button>
          ) : (
            <Button asChild size="sm" variant="secondary">
              <Link href={`/i/${row.original.invite_token}`} target="_blank" rel="noreferrer">
                {t('interviews.openInterview')}
              </Link>
            </Button>
          )}
        </div>
      ),
    },
  ];

  return (
    <div className="space-y-7">
      <header>
        <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-accent">
          {t('interviews.eyebrow')}
        </p>
        <h1 className="mt-2 text-[24px] font-semibold tracking-tight text-foreground">
          {t('interviews.title')}
        </h1>
        <p className="mt-1 max-w-2xl text-[13px] text-muted">{t('interviews.description')}</p>
      </header>

      <div className="grid gap-3 sm:grid-cols-3">
        {loading ? (
          <>
            <Skeleton className="h-20" />
            <Skeleton className="h-20" />
            <Skeleton className="h-20" />
          </>
        ) : (
          <>
            <Card>
              <p className="text-[12px] text-muted">{t('interviews.totalSessions')}</p>
              <p className="mt-2 text-2xl font-semibold tabular-nums text-foreground">
                {interviewRows.length}
              </p>
            </Card>
            <Card>
              <p className="text-[12px] text-muted">{t('interviews.inProgress')}</p>
              <p className="mt-2 text-2xl font-semibold tabular-nums text-foreground">
                {interviewRows.filter((c) => c.status === 'in_progress').length}
              </p>
            </Card>
            <Card>
              <p className="text-[12px] text-muted">{t('interviews.completed')}</p>
              <p className="mt-2 text-2xl font-semibold tabular-nums text-foreground">
                {interviewRows.filter((c) => c.status === 'completed').length}
              </p>
            </Card>
          </>
        )}
      </div>

      {loading ? (
        <div className="space-y-2">
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
        </div>
      ) : interviewRows.length === 0 ? (
        <EmptyState
          icon={<VideoCamera size={34} />}
          title={t('interviews.emptyTitle')}
          description={t('interviews.emptyDescription')}
          action={
            <Button asChild variant="secondary">
              <Link href="/candidates">{t('interviews.openCandidates')}</Link>
            </Button>
          }
        />
      ) : (
        <DataTable
          columns={columns}
          data={interviewRows}
          searchPlaceholder={t('interviews.search')}
          emptyMessage={t('interviews.emptySearch')}
        />
      )}
    </div>
  );
}