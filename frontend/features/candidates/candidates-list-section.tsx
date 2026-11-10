'use client';

import { useSyncExternalStore } from 'react';
import Link from 'next/link';
import { UsersThree } from '@phosphor-icons/react';
import { useI18n } from '@/lib/i18n';
import { useOrgStore } from '@/stores/org-store';
import { useHrCandidatesQuery } from '@/features/hr-views/queries';
import { ListToolbar } from '@/components/hr/list-toolbar';
import { FitFilter } from '@/components/hr/fit-filter';
import { ServerTable } from '@/components/hr/server-table';
import { CampaignGroupList } from '@/components/hr/campaign-group-list';
import { ListEmpty } from '@/components/hr/list-state';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import {
  CANDIDATE_SORTS,
  CANDIDATE_STAGES,
  GROUP_PAGE_SIZE,
  groupRowsQuery,
  hasActiveFilters,
  type ListUrlState,
} from '@/lib/hr-list-params';
import { useCandidateColumns } from './candidate-columns';
import { useCandidatesList } from './use-candidates-list';

const noSubscribe = () => () => undefined;

/** Page origin for invite links; empty during server render. */
function useOrigin(): string {
  return useSyncExternalStore(noSubscribe, () => window.location.origin, () => '');
}

function CandidatesGroupTable({ state, campaignId, page, onPageChange, origin }: {
  state: ListUrlState;
  campaignId: string;
  page: number;
  onPageChange: (page: number) => void;
  origin: string;
}) {
  const { t } = useI18n();
  const { currentOrgId } = useOrgStore();
  const query = useHrCandidatesQuery(currentOrgId, groupRowsQuery('candidates', state, campaignId, page));
  const columns = useCandidateColumns(origin, { withCampaign: false });
  return (
    <ServerTable
      query={query}
      columns={columns}
      page={page}
      pageSize={GROUP_PAGE_SIZE}
      onPageChange={onPageChange}
      emptyMessage={t('hrViews.list.noMatch')}
    />
  );
}

/** First run: no candidate anywhere yet. */
function CandidatesEmpty() {
  const { t } = useI18n();
  return (
    <EmptyState
      icon={<UsersThree size={28} />}
      title={t('candidates.empty')}
      action={<Button asChild><Link href="/jobs">{t('campaigns.title')}</Link></Button>}
    />
  );
}

/** Candidates across the org: server pages, URL filters, grouped by campaign by default. */
export function CandidatesListSection() {
  const { t } = useI18n();
  const origin = useOrigin();
  const { state, set, query, clearFilters } = useCandidatesList();
  const columns = useCandidateColumns(origin);

  return (
    <div className="space-y-4">
      <ListToolbar state={state} set={set} sorts={CANDIDATE_SORTS} groupable searchPlaceholder={t('candidates.searchPlaceholder')}>
        <select
          value={state.stage}
          onChange={(e) => set({ stage: e.target.value === 'all' ? null : e.target.value })}
          aria-label={t('hrViews.list.stage')}
          className="field-control w-44"
        >
          {CANDIDATE_STAGES.map((stage) => (
            <option key={stage} value={stage}>{t(`hrViews.list.stage.${stage}`)}</option>
          ))}
        </select>
        <FitFilter value={state.fit} onChange={(fit) => set({ fit: fit.join(',') })} />
      </ListToolbar>

      {state.view === 'group' ? (
        <CampaignGroupList
          scope="candidates"
          state={state}
          set={set}
          onClearFilters={clearFilters}
          empty={<CandidatesEmpty />}
          renderTable={(campaignId, page, onPageChange) => (
            <CandidatesGroupTable state={state} campaignId={campaignId} page={page} onPageChange={onPageChange} origin={origin} />
          )}
        />
      ) : (
        <ServerTable
          query={query}
          columns={columns}
          page={state.page}
          pageSize={state.pageSize}
          onPageChange={(page) => set({ page }, { resetPage: false })}
          onPageSizeChange={(pageSize) => set({ pageSize })}
          emptyMessage={t('candidates.noMatch')}
          empty={<ListEmpty filtered={hasActiveFilters(state)} onClear={clearFilters} empty={<CandidatesEmpty />} />}
        />
      )}
    </div>
  );
}
