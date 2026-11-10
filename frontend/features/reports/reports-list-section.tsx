'use client';

import { useCallback } from 'react';
import { FileText } from '@phosphor-icons/react';
import { useI18n } from '@/lib/i18n';
import { useOrgStore } from '@/stores/org-store';
import { useHrReportCount, useHrReportsQuery } from '@/features/hr-views/queries';
import { ListToolbar } from '@/components/hr/list-toolbar';
import { FitFilter } from '@/components/hr/fit-filter';
import { FilterChip } from '@/components/hr/filter-chip';
import { ServerTable } from '@/components/hr/server-table';
import { CampaignGroupList } from '@/components/hr/campaign-group-list';
import { ListEmpty } from '@/components/hr/list-state';
import { EmptyState } from '@/components/ui/empty-state';
import { settledTotalPages, usePageClamp, useListUrlState } from '@/hooks/use-list-url-state';
import {
  DECISION_FILTERS,
  FILTER_KEYS,
  GROUP_PAGE_SIZE,
  INTEGRITY_TAGS,
  REPORT_SORTS,
  groupRowsQuery,
  hasActiveFilters,
  reportQuery,
  type ListUrlState,
} from '@/lib/hr-list-params';
import { useReportColumns } from './report-columns';

function ReportsGroupTable({ state, campaignId, page, onPageChange }: {
  state: ListUrlState;
  campaignId: string;
  page: number;
  onPageChange: (page: number) => void;
}) {
  const { t } = useI18n();
  const { currentOrgId } = useOrgStore();
  const query = useHrReportsQuery(currentOrgId, groupRowsQuery('reports', state, campaignId, page));
  const columns = useReportColumns({ withCampaign: false });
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

/** First run: no report in the organization yet. */
function ReportsEmpty() {
  const { t } = useI18n();
  return <EmptyState icon={<FileText size={34} />} title={t('reports.emptyTitle')} description={t('reports.emptyDescription')} />;
}

/** Reports: quick chips, URL filters, grouped by campaign unless one is chosen. */
export function ReportsListSection() {
  const { t } = useI18n();
  const { currentOrgId } = useOrgStore();
  const { state, set } = useListUrlState({ defaultView: 'group', sorts: REPORT_SORTS });
  const query = useHrReportsQuery(currentOrgId, reportQuery(state), { enabled: state.view === 'list' });
  usePageClamp(state.page, state.view === 'list' ? settledTotalPages(query) : undefined, set);
  // Same number as the dashboard card (invariant I3), from the list total.
  const undecided = useHrReportCount(currentOrgId, { campaign_id: state.campaign || undefined, decision: 'none' });
  const columns = useReportColumns();
  const clearFilters = useCallback(() => set(Object.fromEntries(FILTER_KEYS.map((key) => [key, null]))), [set]);
  const noChip = !state.decision && !state.tag && !state.reeval;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2" role="group" aria-label={t('hrViews.list.quickFilters')}>
        <FilterChip active={noChip} onClick={() => set({ decision: null, tag: null, reeval: null })}>
          {t('hrViews.list.chip.all')}
        </FilterChip>
        <FilterChip
          active={state.decision === 'none'}
          onClick={() => set({ decision: state.decision === 'none' ? null : 'none' })}
        >
          {undecided === undefined
            ? t('hrViews.list.chip.undecided')
            : t('hrViews.list.chip.undecidedCount', { count: undecided })}
        </FilterChip>
        <FilterChip active={state.tag === 'RED'} onClick={() => set({ tag: state.tag === 'RED' ? null : 'RED' })}>
          {t('hrViews.list.chip.red')}
        </FilterChip>
        <FilterChip active={state.reeval} onClick={() => set({ reeval: !state.reeval })}>
          {t('hrViews.list.chip.reeval')}
        </FilterChip>
      </div>

      <ListToolbar state={state} set={set} sorts={REPORT_SORTS} groupable searchPlaceholder={t('reports.search')}>
        <select
          value={state.tag}
          onChange={(e) => set({ tag: e.target.value })}
          aria-label={t('report.list.filterTag')}
          className="field-control w-44"
        >
          <option value="">{t('hrViews.list.anyIntegrity')}</option>
          {INTEGRITY_TAGS.map((tag) => <option key={tag} value={tag}>{t(`report.list.tag.${tag}`)}</option>)}
        </select>
        <select
          value={state.decision}
          onChange={(e) => set({ decision: e.target.value })}
          aria-label={t('decision.colHeader')}
          className="field-control w-48"
        >
          <option value="">{t('hrViews.list.anyDecision')}</option>
          {DECISION_FILTERS.map((d) => (
            <option key={d} value={d}>{d === 'none' ? t('decision.none') : t(`decision.label.${d}`)}</option>
          ))}
        </select>
        <FitFilter value={state.fit} onChange={(fit) => set({ fit: fit.join(',') })} />
      </ListToolbar>

      {state.view === 'group' ? (
        <CampaignGroupList
          scope="reports"
          state={state}
          set={set}
          onClearFilters={clearFilters}
          empty={<ReportsEmpty />}
          renderTable={(campaignId, page, onPageChange) => (
            <ReportsGroupTable state={state} campaignId={campaignId} page={page} onPageChange={onPageChange} />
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
          emptyMessage={t('reports.emptySearch')}
          empty={<ListEmpty filtered={hasActiveFilters(state)} onClear={clearFilters} empty={<ReportsEmpty />} />}
        />
      )}
    </div>
  );
}
