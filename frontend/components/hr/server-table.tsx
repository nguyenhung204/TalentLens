'use client';

import type { ReactNode } from 'react';
import type { ColumnDef } from '@tanstack/react-table';
import type { UseQueryResult } from '@tanstack/react-query';
import { CircleNotch } from '@phosphor-icons/react';
import { useI18n } from '@/lib/i18n';
import { useOrgStore } from '@/stores/org-store';
import { DataTable } from '@/components/data-table';
import type { HrPage } from '@/features/hr-views/types';
import { ListError, NoOrgEmpty, RefreshError } from './list-state';

interface ServerTableProps<T> {
  query: UseQueryResult<HrPage<T>>;
  columns: ColumnDef<T, unknown>[];
  /** 1-based page, as on the URL. */
  page: number;
  pageSize: number;
  onPageChange: (page: number) => void;
  onPageSizeChange?: (pageSize: number) => void;
  emptyMessage?: string;
  /** Rendered instead of the table when the settled page has no row at all. */
  empty?: ReactNode;
  rowClassName?: (row: T) => string | undefined;
}

/** Shown over rows that still belong to the previous page/filter while the new one loads. */
export function BusyOverlay({ busy, children }: { busy: boolean; children: ReactNode }) {
  const { t } = useI18n();
  return (
    <div className="relative" aria-busy={busy || undefined}>
      <div className={busy ? 'pointer-events-none opacity-50 transition-opacity' : 'transition-opacity'}>{children}</div>
      {busy && (
        <span role="status" className="absolute right-2 top-2 inline-flex items-center gap-1.5 rounded-md bg-surface px-2 py-1 text-[12px] text-muted shadow-sm">
          <CircleNotch size={13} className="animate-spin" aria-hidden /> {t('common.loading')}
        </span>
      )}
    </div>
  );
}

/**
 * DataTable bound to one `/hr/*` page: manual pagination, header sorting off
 * (it would only sort the visible page). Rows of the previous filter are
 * dimmed while the new page loads; a failed refresh keeps the rows on screen.
 */
export function ServerTable<T>({
  query,
  columns,
  page,
  pageSize,
  onPageChange,
  onPageSizeChange,
  emptyMessage,
  empty,
  rowClassName,
}: ServerTableProps<T>) {
  const { currentOrgId } = useOrgStore();
  if (!currentOrgId) return <NoOrgEmpty />;
  const data = query.data;
  // Rows of another filter are not "older data" worth keeping when the new request failed.
  if (query.isError && (!data || query.isPlaceholderData)) {
    return <ListError error={query.error} onRetry={() => void query.refetch()} />;
  }
  const busy = query.isPlaceholderData;
  if (empty && data && !busy && data.total === 0) return <>{empty}</>;
  return (
    <div className="space-y-2">
      {query.isError && <RefreshError error={query.error} onRetry={() => void query.refetch()} />}
      <BusyOverlay busy={busy}>
        <DataTable
          columns={columns}
          data={data?.items ?? []}
          isLoading={query.isLoading}
          manualPagination
          enableSorting={false}
          pageCount={data?.totalPages ?? 0}
          totalItems={data?.total ?? 0}
          pageIndex={page - 1}
          pageSize={pageSize}
          onPageChange={(index) => onPageChange(index + 1)}
          onPageSizeChange={onPageSizeChange}
          emptyMessage={emptyMessage}
          rowClassName={rowClassName}
        />
      </BusyOverlay>
    </div>
  );
}
