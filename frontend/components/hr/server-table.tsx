'use client';

import type { ColumnDef } from '@tanstack/react-table';
import type { UseQueryResult } from '@tanstack/react-query';
import { DataTable } from '@/components/data-table';
import type { HrPage } from '@/features/hr-views/types';
import { ListError } from './list-state';

interface ServerTableProps<T> {
  query: UseQueryResult<HrPage<T>>;
  columns: ColumnDef<T, unknown>[];
  /** 1-based page, as on the URL. */
  page: number;
  pageSize: number;
  onPageChange: (page: number) => void;
  onPageSizeChange?: (pageSize: number) => void;
  emptyMessage?: string;
}

/**
 * DataTable bound to one `/hr/*` page: manual pagination, header sorting off
 * (it would only sort the visible page), errors with a retry.
 */
export function ServerTable<T>({
  query,
  columns,
  page,
  pageSize,
  onPageChange,
  onPageSizeChange,
  emptyMessage,
}: ServerTableProps<T>) {
  if (query.isError) return <ListError error={query.error} onRetry={() => void query.refetch()} />;
  const data = query.data;
  return (
    <DataTable
      columns={columns}
      data={data?.items ?? []}
      isLoading={query.isPending}
      manualPagination
      enableSorting={false}
      pageCount={data?.totalPages ?? 0}
      totalItems={data?.total ?? 0}
      pageIndex={page - 1}
      pageSize={pageSize}
      onPageChange={(index) => onPageChange(index + 1)}
      onPageSizeChange={onPageSizeChange}
      emptyMessage={emptyMessage}
    />
  );
}
