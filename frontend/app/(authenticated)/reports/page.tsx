'use client';

import Link from 'next/link';
import { FileText } from '@phosphor-icons/react';
import type { ColumnDef } from '@tanstack/react-table';
import { useI18n } from '@/lib/i18n';
import { useReportsQuery } from '@/hooks/queries/use-reports';
import type { ReportListItem } from '@/features/reports/types';
import { Badge, type BadgeVariant } from '@/components/ui/badge';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { Skeleton } from '@/components/ui/skeleton';
import { Button } from '@/components/ui/button';
import { DataTable } from '@/components/data-table';

function reportBadgeVariant(status: ReportListItem['report_status']): BadgeVariant {
  return status === 'ready' ? 'success' : status === 'attention' ? 'destructive' : 'warning';
}

export default function ReportsPage() {
  const { t } = useI18n();
  const reportsQuery = useReportsQuery();
  const reports = reportsQuery.data ?? [];
  const loading = reportsQuery.isPending;
  const readyCount = reports.filter((report) => report.report_status === 'ready').length;
  const processingCount = reports.filter((report) => report.report_status === 'processing').length;
  const attentionCount = reports.filter((report) => report.report_status === 'attention').length;

  const columns: ColumnDef<ReportListItem, unknown>[] = [
    {
      accessorKey: 'full_name', header: t('reports.colCandidate'),
      cell: ({ row }) => <div className="min-w-[10rem]"><div className="text-[13px] font-medium text-foreground">{row.original.full_name}</div><div className="text-[12px] text-muted">{row.original.email}</div></div>,
    },
    {
      accessorKey: 'campaign_title', header: t('reports.colCampaign'),
      cell: ({ row }) => <span className="text-[13px] text-foreground">{row.original.campaign_title}</span>,
    },
    {
      accessorKey: 'report_status', header: t('reports.colStatus'),
      cell: ({ row }) => <Badge variant={reportBadgeVariant(row.original.report_status)}>{t(`reports.status.${row.original.report_status}` as 'reports.status.ready')}</Badge>,
    },
    {
      accessorKey: 'session_id', header: t('reports.colSessionId'),
      cell: ({ row }) => <span className="font-report-mono text-[12px] text-muted">{row.original.session_id.slice(0, 8)}</span>,
    },
    {
      id: 'actions', header: () => <span className="sr-only">{t('reports.colActions')}</span>, enableSorting: false,
      cell: ({ row }) => <div className="flex justify-end"><Button asChild size="sm" variant="secondary"><Link href={`/reports/${row.original.session_id}`}>{t('reports.view')}</Link></Button></div>,
    },
  ];

  return (
    <div className="space-y-7">
      <header>
        <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-accent">{t('reports.eyebrow')}</p>
        <h1 className="mt-2 text-[24px] font-semibold tracking-tight text-foreground">{t('reports.title')}</h1>
        <p className="mt-1 max-w-2xl text-[13px] text-muted">{t('reports.description')}</p>
      </header>

      <div className="grid gap-3 sm:grid-cols-3">
        {loading ? <><Skeleton className="h-20" /><Skeleton className="h-20" /><Skeleton className="h-20" /></> : <>
          <Card><p className="text-[12px] text-muted">{t('reports.totalReports')}</p><p className="mt-2 text-2xl font-semibold tabular-nums text-foreground">{readyCount}</p></Card>
          <Card><p className="text-[12px] text-muted">{t('reports.processing')}</p><p className="mt-2 text-2xl font-semibold tabular-nums text-foreground">{processingCount}</p></Card>
          <Card><p className="text-[12px] text-muted">{t('reports.needsAttention')}</p><p className="mt-2 text-2xl font-semibold tabular-nums text-foreground">{attentionCount}</p></Card>
        </>}
      </div>

      {loading ? (
        <div className="space-y-2"><Skeleton className="h-10 w-full" /><Skeleton className="h-10 w-full" /><Skeleton className="h-10 w-full" /></div>
      ) : reports.length === 0 ? (
        <EmptyState icon={<FileText size={34} />} title={t('reports.emptyTitle')} description={t('reports.emptyDescription')} />
      ) : (
        <DataTable columns={columns} data={reports} searchPlaceholder={t('reports.search')} emptyMessage={t('reports.emptySearch')} />
      )}
    </div>
  );
}
