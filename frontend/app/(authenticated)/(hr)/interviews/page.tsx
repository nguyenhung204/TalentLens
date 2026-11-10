'use client';

import { Suspense, useMemo } from 'react';
import Link from 'next/link';
import type { ColumnDef } from '@tanstack/react-table';
import { VideoCamera } from '@phosphor-icons/react';
import { useI18n } from '@/lib/i18n';
import { useOrgStore } from '@/stores/org-store';
import { Badge, type BadgeVariant } from '@/components/ui/badge';
import { Card } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { ListEmpty } from '@/components/hr/list-state';
import { ListToolbar } from '@/components/hr/list-toolbar';
import { ServerTable } from '@/components/hr/server-table';
import { FitBandCell } from '@/components/hr/fit-band-cell';
import { CampaignLinkCell, CandidateCell } from '@/features/candidates/candidate-columns';
import { useHrCandidateCount, useHrCandidatesQuery } from '@/features/hr-views/queries';
import type { HrCandidateRow } from '@/features/hr-views/types';
import { settledTotalPages, usePageClamp, useListUrlState } from '@/hooks/use-list-url-state';
import { CANDIDATE_SORTS, FILTER_KEYS, candidateQuery, hasActiveFilters } from '@/lib/hr-list-params';

function sessionStatusBadgeVariant(status: string | null): BadgeVariant {
  if (status === 'completed') return 'success';
  if (status === 'in_progress') return 'warning';
  if (status === 'expired') return 'destructive';
  return 'neutral';
}

export default function InterviewsPage() {
  return (
    <Suspense fallback={<Skeleton className="h-32 w-full" />}>
      <InterviewsPageInner />
    </Suspense>
  );
}

/** One count from a list total (pageSize 1). All three cards: chosen campaign only, never the search box. */
function useCount(orgId: string | null, campaign: string, filter: Record<string, string>) {
  return useHrCandidateCount(orgId, { campaign_id: campaign || undefined, ...filter });
}

function InterviewsPageInner() {
  const { t } = useI18n();
  const { currentOrgId } = useOrgStore();
  const { state, set } = useListUrlState({ sorts: CANDIDATE_SORTS });
  const query = useHrCandidatesQuery(currentOrgId, candidateQuery({ ...state, stage: 'started' }));
  usePageClamp(state.page, settledTotalPages(query), set);
  const started = useCount(currentOrgId, state.campaign, { stage: 'started' });
  const inProgress = useCount(currentOrgId, state.campaign, { invite: 'in_progress' });
  const completed = useCount(currentOrgId, state.campaign, { stage: 'interviewed' });

  const columns = useMemo<ColumnDef<HrCandidateRow, unknown>[]>(() => [
    { id: 'candidate', header: t('interviews.colCandidate'), cell: ({ row }) => <CandidateCell row={row.original} /> },
    {
      id: 'campaign',
      header: t('interviews.colCampaign'),
      cell: ({ row }) => <CampaignLinkCell id={row.original.campaign_id} title={row.original.campaign_title} />,
    },
    {
      id: 'status',
      header: t('interviews.colStatus'),
      cell: ({ row }) => (
        <Badge variant={sessionStatusBadgeVariant(row.original.session_status)} className="capitalize">
          {(row.original.session_status ?? '-').replace('_', ' ')}
        </Badge>
      ),
    },
    { id: 'fit', header: t('fit.colHeader'), cell: ({ row }) => <FitBandCell band={row.original.fit_band} /> },
    {
      id: 'session',
      header: t('interviews.colSessionId'),
      cell: ({ row }) => <span className="text-[12px] text-muted">{row.original.session_id?.substring(0, 8) ?? '-'}</span>,
    },
    {
      id: 'actions',
      header: () => <span className="sr-only">{t('interviews.colActions')}</span>,
      cell: ({ row }) => (
        <div className="flex justify-end gap-2">
          {row.original.session_status === 'completed' ? (
            <Button asChild size="sm" variant="secondary">
              <Link href={`/reports/${row.original.session_id}`}>{t('interviews.viewReport')}</Link>
            </Button>
          ) : row.original.invite_token ? (
            <Button asChild size="sm" variant="secondary">
              <Link href={`/i/${row.original.invite_token}`} target="_blank" rel="noreferrer">
                {t('interviews.openInterview')}
              </Link>
            </Button>
          ) : null}
        </div>
      ),
    },
  ], [t]);

  const cards: Array<[string, number | undefined]> = [
    [t('interviews.totalSessions'), started],
    [t('interviews.inProgress'), inProgress],
    [t('interviews.completed'), completed],
  ];

  return (
    <div className="space-y-7">
      <header>
        <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-accent">{t('interviews.eyebrow')}</p>
        <h1 className="mt-2 text-[24px] font-semibold tracking-tight text-foreground">{t('interviews.title')}</h1>
        <p className="mt-1 max-w-2xl text-[13px] text-muted">{t('interviews.description')}</p>
      </header>

      <div className="grid gap-3 sm:grid-cols-3">
        {cards.map(([label, value]) => (
          <Card key={label}>
            <p className="text-[12px] text-muted">{label}</p>
            {!currentOrgId
              ? <p className="mt-2 text-2xl font-semibold text-muted">—</p>
              : value === undefined
              ? <Skeleton className="mt-2 h-8 w-16" />
              : <p className="mt-2 text-2xl font-semibold tabular-nums text-foreground">{value}</p>}
          </Card>
        ))}
      </div>

      <ListToolbar state={state} set={set} sorts={CANDIDATE_SORTS} searchPlaceholder={t('interviews.search')} />
      <ServerTable
        query={query}
        columns={columns}
        page={state.page}
        pageSize={state.pageSize}
        onPageChange={(page) => set({ page }, { resetPage: false })}
        onPageSizeChange={(pageSize) => set({ pageSize })}
        emptyMessage={t('interviews.emptySearch')}
        empty={
          <ListEmpty
            filtered={hasActiveFilters(state)}
            onClear={() => set(Object.fromEntries(FILTER_KEYS.map((key) => [key, null])))}
            empty={
              <EmptyState
                icon={<VideoCamera size={28} />}
                title={t('interviews.emptyTitle')}
                description={t('interviews.emptyDescription')}
              />
            }
          />
        }
      />
    </div>
  );
}
