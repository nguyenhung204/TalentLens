'use client';

import { useEffect, useMemo } from 'react';
import Link from 'next/link';
import type { ColumnDef } from '@tanstack/react-table';
import { useI18n } from '@/lib/i18n';
import { useOrgStore } from '@/stores/org-store';
import { RowActionsMenu } from '@/components/row-actions-menu';
import { showToast } from '@/components/toast-stack';
import { DataTable } from '@/components/data-table';
import {
  useCandidatesQuery,
  useRemoveCandidateMutation,
  type AggregatedCandidate,
} from '@/hooks/queries/use-candidates';

function statusBadgeClass(status: string): string {
  switch (status) {
    case 'completed':
      return 'bg-success/10 text-success border-success/20';
    case 'in_progress':
    case 'invited':
      return 'bg-warning/10 text-warning border-warning/20';
    case 'expired':
      return 'bg-destructive/10 text-destructive border-destructive/20';
    default:
      return 'bg-muted/10 text-muted border-border';
  }
}

export default function CandidatesPage() {
  const { t } = useI18n();
  const { currentOrgId, fetchOrgs } = useOrgStore();

  const candidatesQuery = useCandidatesQuery(currentOrgId);
  const removeCandidate = useRemoveCandidateMutation(currentOrgId);
  const rows = candidatesQuery.data ?? [];
  const loading = Boolean(currentOrgId) && candidatesQuery.isPending;
  const error = candidatesQuery.error
    ? (candidatesQuery.error as Error).message
    : null;

  useEffect(() => {
    void fetchOrgs();
  }, [fetchOrgs]);

  async function handleRemove(row: AggregatedCandidate) {
    if (!window.confirm(t('campaigns.removeCandidateConfirm'))) return;
    try {
      await removeCandidate.mutateAsync(row);
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : 'Failed to remove candidate',
        'error',
      );
    }
  }

  const columns = useMemo<ColumnDef<AggregatedCandidate, unknown>[]>(
    () => [
      {
        accessorKey: 'full_name',
        header: 'Candidate',
        cell: ({ row }) => (
          <div>
            <div className="font-medium text-foreground">
              {row.original.full_name}
            </div>
            <div className="text-xs text-muted">{row.original.email}</div>
          </div>
        ),
      },
      {
        accessorKey: 'campaign_title',
        header: 'Campaign',
        cell: ({ row }) => (
          <Link
            href={`/campaigns/${row.original.campaign_id}`}
            className="text-accent hover:underline"
            onClick={(e) => e.stopPropagation()}
          >
            {row.original.campaign_title}
          </Link>
        ),
      },
      {
        accessorKey: 'status',
        header: 'Status',
        cell: ({ row }) => (
          <span
            className={`rounded-full border px-2 py-0.5 text-xs font-medium capitalize ${statusBadgeClass(row.original.status)}`}
          >
            {row.original.status.replace('_', ' ')}
          </span>
        ),
      },
      {
        id: 'review',
        header: 'Review',
        enableSorting: false,
        cell: ({ row }) =>
          row.original.session_id ? (
            <Link
              href={`/campaigns/${row.original.campaign_id}/candidates/${row.original.candidate_id}/review`}
              className="text-xs font-medium text-accent hover:underline"
              onClick={(e) => e.stopPropagation()}
            >
              {t('review.title')}
            </Link>
          ) : (
            <span className="text-xs text-muted">—</span>
          ),
      },
      {
        id: 'actions',
        header: () => <span className="sr-only">Actions</span>,
        enableSorting: false,
        cell: ({ row }) => {
          const busy =
            removeCandidate.isPending &&
            removeCandidate.variables?.key === row.original.key;
          return (
            <div className="flex justify-end">
              <RowActionsMenu
                ariaLabel={t('common.moreActions')}
                actions={[
                  {
                    label: busy
                      ? t('common.deleting')
                      : t('campaigns.removeCandidate'),
                    destructive: true,
                    disabled:
                      busy ||
                      row.original.status === 'in_progress' ||
                      row.original.invite_status === 'IN_PROGRESS',
                    onSelect: () => void handleRemove(row.original),
                  },
                ]}
              />
            </div>
          );
        },
      },
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [t, removeCandidate.isPending, removeCandidate.variables],
  );

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <div>
        <h1 className="text-lg font-semibold text-foreground">
          {t('nav.candidates')}
        </h1>
        <p className="mt-1 text-sm text-muted">
          All candidates across your campaigns.
        </p>
      </div>

      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}

      {loading ? (
        <div className="h-32 animate-pulse rounded-lg bg-foreground/5" />
      ) : rows.length === 0 ? (
        <div className="rounded-lg border border-border bg-surface p-8 text-center">
          <p className="text-sm text-muted">
            No candidates yet. Add candidates from a campaign.
          </p>
          <Link
            href="/campaigns"
            className="mt-3 inline-block rounded-md bg-accent px-3.5 py-2 text-sm font-medium text-white hover:bg-accent-hover transition-colors"
          >
            {t('campaigns.title')}
          </Link>
        </div>
      ) : (
        <DataTable
          columns={columns}
          data={rows}
          searchPlaceholder="Search candidates…"
          emptyMessage="No candidates match your search."
        />
      )}
    </div>
  );
}
