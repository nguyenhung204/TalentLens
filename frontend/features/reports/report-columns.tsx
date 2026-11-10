'use client';

import { useMemo } from 'react';
import Link from 'next/link';
import type { ColumnDef } from '@tanstack/react-table';
import { useI18n } from '@/lib/i18n';
import { Badge, type BadgeVariant } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { FitBandCell } from '@/components/hr/fit-band-cell';
import { CampaignLinkCell, CandidateCell } from '@/features/candidates/candidate-columns';
import type { HrReportRow } from '@/features/hr-views/types';
import { reportIntegrityTag } from './list-filter';

function integrityBadgeVariant(tag: ReturnType<typeof reportIntegrityTag>): BadgeVariant {
  return tag === 'GREEN' ? 'success' : tag === 'YELLOW' ? 'warning' : tag === 'RED' ? 'destructive' : 'neutral';
}

function decisionBadgeVariant(decision: NonNullable<HrReportRow['hr_decision']>): BadgeVariant {
  return decision === 'shortlist' ? 'success' : decision === 'reject' ? 'destructive' : 'warning';
}

export function formatTrust(value: HrReportRow['final_trust_score']): string {
  const num = value == null || value === '' ? NaN : Number(value);
  return Number.isFinite(num) ? `${Math.round(num <= 1 ? num * 100 : num)}%` : '-';
}

/** Report list columns. Fit is a band only; `/hr/reports` never sends the raw score. */
export function useReportColumns({ withCampaign = true } = {}) {
  const { t } = useI18n();
  return useMemo<ColumnDef<HrReportRow, unknown>[]>(() => {
    const columns: ColumnDef<HrReportRow, unknown>[] = [
      {
        id: 'candidate',
        header: t('reports.colCandidate'),
        cell: ({ row }) => <CandidateCell row={{ ...row.original, phone: null }} />,
      },
      {
        id: 'campaign',
        header: t('reports.colCampaign'),
        cell: ({ row }) => <CampaignLinkCell id={row.original.campaign_id} title={row.original.campaign_title} />,
      },
      {
        id: 'integrity',
        header: t('report.list.colIntegrity'),
        cell: ({ row }) => {
          const tag = reportIntegrityTag(row.original);
          return (
            <div className="flex flex-col items-start gap-1">
              <Badge variant={integrityBadgeVariant(tag)}>{t(`report.list.tag.${tag}`)}</Badge>
              {row.original.needs_re_evaluation && (
                <span className="text-[11px] text-warning">{t('report.list.needsReEval')}</span>
              )}
            </div>
          );
        },
      },
      { id: 'fit', header: t('fit.colHeader'), cell: ({ row }) => <FitBandCell band={row.original.fit_band} /> },
      {
        id: 'decision',
        header: t('decision.colHeader'),
        cell: ({ row }) => row.original.hr_decision
          ? <Badge variant={decisionBadgeVariant(row.original.hr_decision)}>{t(`decision.label.${row.original.hr_decision}`)}</Badge>
          : <span className="text-[12px] text-muted">{t('decision.none')}</span>,
      },
      {
        id: 'trust',
        header: t('report.list.colTrust'),
        cell: ({ row }) => (
          <span className="font-report-mono text-[12px] tabular-nums text-foreground">
            {formatTrust(row.original.final_trust_score)}
          </span>
        ),
      },
      {
        id: 'actions',
        header: () => <span className="sr-only">{t('reports.colActions')}</span>,
        cell: ({ row }) => (
          <div className="flex justify-end">
            <Button asChild size="sm" variant="secondary">
              <Link href={`/reports/${row.original.session_id}`}>{t('reports.view')}</Link>
            </Button>
          </div>
        ),
      },
    ];
    return withCampaign ? columns : columns.filter((c) => c.id !== 'campaign');
  }, [t, withCampaign]);
}
