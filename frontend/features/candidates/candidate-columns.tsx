'use client';

import { useMemo } from 'react';
import Link from 'next/link';
import type { ColumnDef } from '@tanstack/react-table';
import { useI18n } from '@/lib/i18n';
import { Badge } from '@/components/ui/badge';
import { statusBadgeVariant, statusLabel } from '@/features/campaigns/status';
import { CandidateRowActions } from '@/components/candidate-row-actions';
import { FitBandCell } from '@/components/hr/fit-band-cell';
import { InviteStateBadge } from '@/components/hr/invite-state-badge';
import type { HrCandidateRow } from '@/features/hr-views/types';

/** Candidate cell shared by the HR candidate tables: name, email, phone, truncated safely. */
export function CandidateCell({ row }: { row: Pick<HrCandidateRow, 'full_name' | 'email' | 'phone'> }) {
  return (
    <div className="min-w-[10rem] max-w-[16rem]">
      <div className="truncate text-[13px] font-medium text-foreground" title={row.full_name}>{row.full_name}</div>
      <div className="truncate text-[12px] text-muted" title={row.email}>{row.email}</div>
      {row.phone && <div className="text-[12px] text-muted">{row.phone}</div>}
    </div>
  );
}

export function CampaignLinkCell({ id, title }: { id: string; title: string }) {
  return (
    <Link
      href={`/jobs/${id}`}
      title={title}
      className="block max-w-[14rem] truncate text-[13px] font-medium text-accent hover:underline"
      onClick={(e) => e.stopPropagation()}
    >
      {title}
    </Link>
  );
}

/** Columns: candidate, campaign, status, invite, fit, actions. */
export function useCandidateColumns(origin: string, { withCampaign = true } = {}) {
  const { t } = useI18n();
  return useMemo<ColumnDef<HrCandidateRow, unknown>[]>(() => {
    const columns: ColumnDef<HrCandidateRow, unknown>[] = [
      { id: 'candidate', header: t('candidates.colCandidate'), cell: ({ row }) => <CandidateCell row={row.original} /> },
      {
        id: 'campaign',
        header: t('candidates.colCampaign'),
        cell: ({ row }) => <CampaignLinkCell id={row.original.campaign_id} title={row.original.campaign_title} />,
      },
      {
        id: 'status',
        header: t('candidates.colStatus'),
        cell: ({ row }) => <Badge variant={statusBadgeVariant(row.original.status)}>{statusLabel(t, row.original.status)}</Badge>,
      },
      { id: 'invite', header: t('hrViews.list.colInvite'), cell: ({ row }) => <InviteStateBadge state={row.original.invite_state} /> },
      { id: 'fit', header: t('fit.colHeader'), cell: ({ row }) => <FitBandCell band={row.original.fit_band} /> },
      {
        id: 'actions',
        header: () => <span className="sr-only">{t('common.actions')}</span>,
        cell: ({ row }) => <CandidateRowActions candidate={row.original} origin={origin} />,
      },
    ];
    return withCampaign ? columns : columns.filter((c) => c.id !== 'campaign');
  }, [t, origin, withCampaign]);
}
