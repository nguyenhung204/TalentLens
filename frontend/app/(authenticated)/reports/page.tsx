'use client';

import Link from 'next/link';
import { FileText } from '@phosphor-icons/react';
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

function statusBadgeVariant(status: string): BadgeVariant {
  if (status === 'completed') return 'success';
  if (['in_progress', 'invited'].includes(status)) return 'warning';
  if (status === 'expired') return 'destructive';
  return 'neutral';
}

export default function ReportsPage() {
  const { t } = useI18n();
  const { currentOrgId } = useOrgStore();
  const candidatesQuery = useCandidatesQuery(currentOrgId);
  const candidates = candidatesQuery.data ?? [];
  const completedCandidates = candidates.filter((c) => c.session_id && c.status === 'completed');
  const loading = candidatesQuery.isPending;

  const columns: ColumnDef<AggregatedCandidate, unknown>[] = [
    {
      accessorKey: 'full_name',
      header: t('reports.colCandidate'),
      cell: ({ row }) => (
        <div className="min-w-[10rem]">
          <div className="text-[13px] font-medium text-foreground">{row.original.full_name}</div>
          <div className="text-[12px] text-muted">{row.original.email}</div>
        </div>
      ),
    },
    {
      accessorKey: 'campaign_title',
      header: t('reports.colCampaign'),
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
      header: t('reports.colStatus'),
      cell: ({ row }) => (
        <Badge variant={statusBadgeVariant(row.original.status)} className="capitalize">
          {row.original.status.replace('_', ' ')}
        </Badge>
      ),
    },
    {
      accessorKey: 'session_id',
      header: t('reports.colSessionId'),
      cell: ({ row }) => (
        <span className="text-[12px] text-muted">
          {row.original.session_id?.substring(0, 8) ?? '-'}
        </span>
      ),
    },
    {
      id: 'actions',
      header: () => <span className="sr-only">{t('reports.colActions')}</span>,
      enableSorting: false,
      cell: ({ row }) => (
        <div className="flex justify-end">
          <Button asChild size="sm" variant="secondary">
            <Link
              href={`/jobs/${row.original.campaign_id}/candidates/${row.original.candidate_id}/review`}
            >
              {t('reports.view')}
            </Link>
          </Button>
        </div>
      ),
    },
  ];

  return (
    <div className="space-y-7">
      <header>
        <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-accent">
          {t('reports.eyebrow')}
        </p>
        <h1 className="mt-2 text-[24px] font-semibold tracking-tight text-foreground">
          {t('reports.title')}
        </h1>
        <p className="mt-1 max-w-2xl text-[13px] text-muted">{t('reports.description')}</p>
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
              <p className="text-[12px] text-muted">{t('reports.totalReports')}</p>
              <p className="mt-2 text-2xl font-semibold tabular-nums text-foreground">
                {completedCandidates.length}
              </p>
            </Card>
            <Card>
              <p className="text-[12px] text-muted">{t('reports.pendingReviews')}</p>
              <p className="mt-2 text-2xl font-semibold tabular-nums text-foreground">
                {candidates.filter((c) => c.session_id && c.status !== 'completed').length}
              </p>
            </Card>
            <Card>
              <p className="text-[12px] text-muted">{t('reports.reviewCompletion')}</p>
              <p className="mt-2 text-2xl font-semibold tabular-nums text-foreground">
                {candidates.length
                  ? `${Math.round((completedCandidates.length / Math.max(1, candidates.length)) * 100)}%`
                  : '0%'}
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
      ) : completedCandidates.length === 0 ? (
        <EmptyState
          icon={<FileText size={34} />}
          title={t('reports.emptyTitle')}
          description={t('reports.emptyDescription')}
          action={
            <Button asChild variant="secondary">
              <Link href="/candidates">{t('reports.openCandidates')}</Link>
            </Button>
          }
        />
      ) : (
        <DataTable
          columns={columns}
          data={completedCandidates}
          searchPlaceholder={t('reports.search')}
          emptyMessage={t('reports.emptySearch')}
        />
      )}
    </div>
  );
}