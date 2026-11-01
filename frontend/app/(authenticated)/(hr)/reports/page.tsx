'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import { FileText } from '@phosphor-icons/react';
import type { ColumnDef } from '@tanstack/react-table';
import { useI18n } from '@/lib/i18n';
import { useReportsQuery } from '@/hooks/queries/use-reports';
import type { ReportListItem } from '@/features/reports/types';
import {
  TAG_FILTERS,
  filterReportsByTag,
  reportIntegrityTag,
  type TagFilter,
} from '@/features/reports/list-filter';
import { Badge, type BadgeVariant } from '@/components/ui/badge';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { Skeleton } from '@/components/ui/skeleton';
import { Button } from '@/components/ui/button';
import { DataTable } from '@/components/data-table';
import { FitMeter } from '@/components/report/primitives';
import { fitLevel } from '@/lib/report-model';

function integrityBadgeVariant(tag: Exclude<TagFilter, 'all'>): BadgeVariant {
  return tag === 'GREEN' ? 'success' : tag === 'YELLOW' ? 'warning' : tag === 'RED' ? 'destructive' : 'neutral';
}

function formatTrust(value: ReportListItem['final_trust_score']): string {
  const num = value == null || value === '' ? NaN : Number(value);
  return Number.isFinite(num) ? `${Math.round((num <= 1 ? num * 100 : num))}%` : '-';
}

function decisionBadgeVariant(decision: NonNullable<ReportListItem['hr_decision']>): BadgeVariant {
  return decision === 'shortlist' ? 'success' : decision === 'reject' ? 'destructive' : 'warning';
}

function reportBadgeVariant(status: ReportListItem['report_status']): BadgeVariant {
  return status === 'ready' ? 'success' : status === 'attention' ? 'destructive' : 'warning';
}

export default function ReportsPage() {
  const { t } = useI18n();
  const reportsQuery = useReportsQuery();
  const [tagFilter, setTagFilter] = useState<TagFilter>('all');
  const allReports = useMemo(() => reportsQuery.data ?? [], [reportsQuery.data]);
  const reports = useMemo(() => filterReportsByTag(allReports, tagFilter), [allReports, tagFilter]);
  const loading = reportsQuery.isPending;
  const readyCount = allReports.filter((report) => report.report_status === 'ready').length;
  const processingCount = allReports.filter((report) => report.report_status === 'processing').length;
  const attentionCount = allReports.filter((report) => report.report_status === 'attention').length;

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
      id: 'integrity', header: t('report.list.colIntegrity'),
      accessorFn: (row) => reportIntegrityTag(row),
      cell: ({ row }) => {
        const tag = reportIntegrityTag(row.original);
        return (
          <div className="flex flex-col items-start gap-1">
            <Badge variant={integrityBadgeVariant(tag)}>{t(`report.list.tag.${tag}`)}</Badge>
            {row.original.needs_re_evaluation && <span className="text-[11px] text-warning">{t('report.list.needsReEval')}</span>}
          </div>
        );
      },
    },
    {
      id: 'fit', header: t('fit.colHeader'),
      accessorFn: (row) => Number(row.overall_score ?? -1),
      cell: ({ row }) => {
        const level = fitLevel(row.original.overall_score);
        if (!level) return <span className="text-[12px] text-muted">-</span>;
        return (
          <div className="w-28">
            <p className="text-[12px] font-medium text-foreground">{t(`fit.level.${level}`)}</p>
            <div className="mt-1"><FitMeter level={level} /></div>
          </div>
        );
      },
    },
    {
      id: 'decision', header: t('decision.colHeader'),
      accessorFn: (row) => row.hr_decision ?? '',
      cell: ({ row }) => row.original.hr_decision
        ? <Badge variant={decisionBadgeVariant(row.original.hr_decision)}>{t(`decision.label.${row.original.hr_decision}`)}</Badge>
        : <span className="text-[12px] text-muted">{t('decision.none')}</span>,
    },
    {
      id: 'trust', header: t('report.list.colTrust'),
      accessorFn: (row) => Number(row.final_trust_score ?? -1),
      cell: ({ row }) => <span className="font-report-mono text-[12px] tabular-nums text-foreground">{formatTrust(row.original.final_trust_score)}</span>,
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

      {!loading && allReports.length > 0 && (
        <div className="flex flex-wrap items-center gap-2" role="group" aria-label={t('report.list.filterTag')}>
          <span className="text-[12px] text-muted">{t('report.list.filterTag')}:</span>
          {TAG_FILTERS.map((value) => (
            <button
              key={value}
              type="button"
              aria-pressed={tagFilter === value}
              onClick={() => setTagFilter(value)}
              className={`rounded-full border px-3 py-1 text-[12px] font-medium transition-colors ${
                tagFilter === value ? 'border-accent bg-accent text-white' : 'border-border text-muted hover:text-foreground'
              }`}
            >
              {value === 'all' ? t('report.list.filterAll') : t(`report.list.tag.${value}`)}
            </button>
          ))}
        </div>
      )}

      {loading ? (
        <div className="space-y-2"><Skeleton className="h-10 w-full" /><Skeleton className="h-10 w-full" /><Skeleton className="h-10 w-full" /></div>
      ) : allReports.length === 0 ? (
        <EmptyState icon={<FileText size={34} />} title={t('reports.emptyTitle')} description={t('reports.emptyDescription')} />
      ) : (
        <DataTable columns={columns} data={reports} searchPlaceholder={t('reports.search')} emptyMessage={t('reports.emptySearch')} />
      )}
    </div>
  );
}
