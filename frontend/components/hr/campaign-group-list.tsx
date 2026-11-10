'use client';

import type { ReactNode } from 'react';
import { CaretLeft, CaretRight } from '@phosphor-icons/react';
import { useI18n } from '@/lib/i18n';
import { useOrgStore } from '@/stores/org-store';
import { Skeleton } from '@/components/ui/skeleton';
import { useCampaignGroupsQuery } from '@/features/hr-views/queries';
import type { GroupScope } from '@/features/hr-views/types';
import { groupQuery, hasActiveFilters, type ListUrlState, type UrlPatch } from '@/lib/hr-list-params';
import { settledTotalPages, usePageClamp, type SetUrlOptions } from '@/hooks/use-list-url-state';
import { CampaignGroupSection, type GroupTableRenderer } from './campaign-group-section';
import { ListEmpty, ListError, NoOrgEmpty, RefreshError } from './list-state';
import { BusyOverlay } from './server-table';

/** Number of groups expanded when a page of groups loads. */
export const OPEN_GROUPS = 3;

interface CampaignGroupListProps {
  scope: GroupScope;
  state: ListUrlState;
  set: (patch: UrlPatch, options?: SetUrlOptions) => void;
  onClearFilters?: () => void;
  /** The page's first-run empty state, shown when no filter is on. */
  empty: ReactNode;
  renderTable: GroupTableRenderer;
}

/**
 * Grouped-by-campaign view. Headers come from `/hr/campaign-groups` (same
 * filters as the list), each group pages its own rows through the list
 * endpoint with `campaign_id`.
 */
export function CampaignGroupList({ scope, state, set, onClearFilters, empty, renderTable }: CampaignGroupListProps) {
  const { t } = useI18n();
  const { currentOrgId } = useOrgStore();
  const params = groupQuery(scope, state);
  const query = useCampaignGroupsQuery(currentOrgId, scope, params);
  usePageClamp(state.page, settledTotalPages(query), set);

  if (!currentOrgId) return <NoOrgEmpty />;
  if (query.isError && (!query.data || query.isPlaceholderData)) {
    return <ListError error={query.error} onRetry={() => void query.refetch()} />;
  }
  if (!query.data) {
    return <div className="space-y-2"><Skeleton className="h-12 w-full" /><Skeleton className="h-12 w-full" /></div>;
  }

  const { items, totalPages } = query.data;
  const busy = query.isPlaceholderData;
  if (items.length === 0 && !busy) {
    return <ListEmpty filtered={hasActiveFilters(state)} onClear={onClearFilters} empty={empty} />;
  }
  // A new key per page/filter set remounts sections so the first ones open again.
  const keyPrefix = JSON.stringify(params);

  return (
    <div className="space-y-3">
      {query.isError && <RefreshError error={query.error} onRetry={() => void query.refetch()} />}
      <BusyOverlay busy={busy}>
        <div className="space-y-3">
          {items.map((group, index) => (
            <CampaignGroupSection
              key={`${keyPrefix}:${group.campaign_id}`}
              group={group}
              defaultOpen={index < OPEN_GROUPS}
              onOnlyThis={(campaign) => set({ campaign, view: null })}
              renderTable={renderTable}
            />
          ))}
        </div>
      </BusyOverlay>
      {totalPages > 1 && (
        <nav className="flex items-center justify-end gap-2 text-[12px] text-muted" aria-label={t('hrViews.list.groupPages')}>
          <button
            type="button"
            disabled={state.page <= 1}
            onClick={() => set({ page: state.page - 1 }, { resetPage: false })}
            className="inline-flex items-center gap-1 rounded border border-border px-2 py-1 disabled:opacity-35"
          >
            <CaretLeft size={11} weight="bold" /> {t('table.previous')}
          </button>
          <span className="tabular-nums">{t('table.pageOf', { page: state.page, total: totalPages })}</span>
          <button
            type="button"
            disabled={state.page >= totalPages}
            onClick={() => set({ page: state.page + 1 }, { resetPage: false })}
            className="inline-flex items-center gap-1 rounded border border-border px-2 py-1 disabled:opacity-35"
          >
            {t('table.next')} <CaretRight size={11} weight="bold" />
          </button>
        </nav>
      )}
    </div>
  );
}
