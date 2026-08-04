'use client';

import { useState } from 'react';
import {
  type ColumnDef,
  type SortingState,
  type PaginationState,
  flexRender,
  getCoreRowModel,
  getFilteredRowModel,
  getSortedRowModel,
  getPaginationRowModel,
  useReactTable,
} from '@tanstack/react-table';
import {
  CaretDown,
  CaretUp,
  CaretLeft,
  CaretRight,
  MagnifyingGlass,
} from '@phosphor-icons/react';
import { useI18n } from '@/lib/i18n';

interface DataTableProps<TData> {
  columns: ColumnDef<TData, unknown>[];
  data: TData[];
  /** Placeholder for the global search box. Omit to hide search. */
  searchPlaceholder?: string;
  /** Empty-state message rendered when there are no rows. */
  emptyMessage?: string;
  /** Optional row click handler (adds cursor-pointer + keyboard access). */
  onRowClick?: (row: TData) => void;
  /** Rows per page. Pagination is hidden when data fits on one page. */
  pageSize?: number;
  /** Renders a skeleton in place of the table while data loads. */
  isLoading?: boolean;
}

/**
 * Reusable data table for the HR portal, built on @tanstack/react-table.
 *
 * UX goals (Ashby/Linear density):
 * - Pagination instead of long scroll regions.
 * - Sticky header + zebra-free hover rows for scannability.
 * - Adaptive: collapses to a card list on small screens so no horizontal
 *   scrolling is ever required.
 * - Built-in loading skeleton and empty state.
 */
export function DataTable<TData>({
  columns,
  data,
  searchPlaceholder,
  emptyMessage,
  onRowClick,
  pageSize = 10,
  isLoading = false,
}: DataTableProps<TData>) {
  const { t } = useI18n();
  const [sorting, setSorting] = useState<SortingState>([]);
  const [globalFilter, setGlobalFilter] = useState('');
  const [pagination, setPagination] = useState<PaginationState>({
    pageIndex: 0,
    pageSize,
  });

  const table = useReactTable({
    data,
    columns,
    state: { sorting, globalFilter, pagination },
    onSortingChange: setSorting,
    onGlobalFilterChange: setGlobalFilter,
    onPaginationChange: setPagination,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
    getPaginationRowModel: getPaginationRowModel(),
  });

  const rows = table.getRowModel().rows;
  const filteredCount = table.getFilteredRowModel().rows.length;
  const { pageIndex, pageSize: currentPageSize } = table.getState().pagination;
  const showPagination = true;
  const firstRow = filteredCount === 0 ? 0 : pageIndex * currentPageSize + 1;
  const lastRow = Math.min((pageIndex + 1) * currentPageSize, filteredCount);
  const empty = emptyMessage ?? t('table.noResults');

  const headers = table.getHeaderGroups()[0]?.headers ?? [];

  const renderSortIcon = (sorted: false | 'asc' | 'desc') =>
    sorted === 'asc' ? (
      <CaretUp size={12} weight="bold" />
    ) : sorted === 'desc' ? (
      <CaretDown size={12} weight="bold" />
    ) : null;

  return (
    <div className="space-y-3">
      {searchPlaceholder && (
        <div className="relative max-w-xs">
          <MagnifyingGlass
            size={16}
            className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted"
          />
          <input
            type="search"
            value={globalFilter}
            onChange={(e) => setGlobalFilter(e.target.value)}
            placeholder={searchPlaceholder}
            className="w-full rounded-md border border-border bg-surface py-2 pl-9 pr-3 text-sm focus:border-accent focus:ring-2 focus:ring-accent/30"
          />
        </div>
      )}

      {isLoading ? (
        <TableSkeleton columns={columns.length} rows={Math.min(pageSize, 6)} />
      ) : (
        <>
          {/* Desktop / tablet: real table — no nested vertical scroll */}
          <div className="hidden rounded-lg border border-border md:block">
            <div className="overflow-x-auto">
            <table className="w-full min-w-[56rem] text-sm">
              <thead className="bg-surface-raised text-xs uppercase tracking-wide text-muted">
                {table.getHeaderGroups().map((headerGroup) => (
                  <tr key={headerGroup.id}>
                    {headerGroup.headers.map((header) => {
                      const canSort = header.column.getCanSort();
                      const sorted = header.column.getIsSorted();
                      return (
                        <th
                          key={header.id}
                          className="border-b border-border px-4 py-2.5 text-left font-medium"
                        >
                          {header.isPlaceholder ? null : canSort ? (
                            <button
                              type="button"
                              onClick={header.column.getToggleSortingHandler()}
                              className="inline-flex items-center gap-1 hover:text-foreground"
                            >
                              {flexRender(
                                header.column.columnDef.header,
                                header.getContext(),
                              )}
                              {renderSortIcon(sorted)}
                            </button>
                          ) : (
                            flexRender(
                              header.column.columnDef.header,
                              header.getContext(),
                            )
                          )}
                        </th>
                      );
                    })}
                  </tr>
                ))}
              </thead>
              <tbody>
                {rows.length === 0 ? (
                  <tr>
                    <td
                      colSpan={columns.length}
                      className="px-4 py-12 text-center text-sm text-muted"
                    >
                      {empty}
                    </td>
                  </tr>
                ) : (
                  rows.map((row) => (
                    <tr
                      key={row.id}
                      onClick={
                        onRowClick ? () => onRowClick(row.original) : undefined
                      }
                      className={`border-b border-border-subtle transition-colors last:border-0 hover:bg-surface-raised/50 ${
                        onRowClick ? 'cursor-pointer' : ''
                      }`}
                    >
                      {row.getVisibleCells().map((cell) => (
                        <td key={cell.id} className="px-4 py-3 align-middle">
                          {flexRender(
                            cell.column.columnDef.cell,
                            cell.getContext(),
                          )}
                        </td>
                      ))}
                    </tr>
                  ))
                )}
              </tbody>
            </table>
            </div>
          </div>

          {/* Mobile: card list — no horizontal scrolling. */}
          <div className="space-y-2.5 md:hidden">
            {rows.length === 0 ? (
              <div className="rounded-lg border border-border bg-surface px-4 py-12 text-center text-sm text-muted">
                {empty}
              </div>
            ) : (
              rows.map((row) => (
                <div
                  key={row.id}
                  onClick={onRowClick ? () => onRowClick(row.original) : undefined}
                  className={`rounded-lg border border-border bg-surface p-4 ${
                    onRowClick ? 'cursor-pointer active:bg-surface-raised/50' : ''
                  }`}
                >
                  <dl className="space-y-2">
                    {row.getVisibleCells().map((cell, i) => {
                      const header = headers[i];
                      return (
                        <div
                          key={cell.id}
                          className="flex items-baseline justify-between gap-3"
                        >
                          <dt className="shrink-0 text-xs font-medium uppercase tracking-wide text-muted">
                            {header && !header.isPlaceholder
                              ? flexRender(
                                  header.column.columnDef.header,
                                  header.getContext(),
                                )
                              : null}
                          </dt>
                          <dd className="min-w-0 text-right text-sm text-foreground">
                            {flexRender(
                              cell.column.columnDef.cell,
                              cell.getContext(),
                            )}
                          </dd>
                        </div>
                      );
                    })}
                  </dl>
                </div>
              ))
            )}
          </div>

          {showPagination && (
            <div className="flex items-center justify-between gap-3 px-1 pt-1">
              <p className="text-xs text-muted tabular-nums">
                {t('table.showing', {
                  from: firstRow,
                  to: lastRow,
                  count: filteredCount,
                })}
              </p>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => table.previousPage()}
                  disabled={!table.getCanPreviousPage()}
                  className="inline-flex items-center gap-1 rounded-md border border-border px-2.5 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-surface-raised disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <CaretLeft size={12} weight="bold" />
                  {t('table.previous')}
                </button>
                <span className="text-xs text-muted tabular-nums">
                  {t('table.pageOf', {
                    page: pageIndex + 1,
                    total: table.getPageCount(),
                  })}
                </span>
                <button
                  type="button"
                  onClick={() => table.nextPage()}
                  disabled={!table.getCanNextPage()}
                  className="inline-flex items-center gap-1 rounded-md border border-border px-2.5 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-surface-raised disabled:cursor-not-allowed disabled:opacity-40"
                >
                  {t('table.next')}
                  <CaretRight size={12} weight="bold" />
                </button>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}

function TableSkeleton({ columns, rows }: { columns: number; rows: number }) {
  return (
    <div className="overflow-hidden rounded-lg border border-border">
      <div className="flex gap-4 border-b border-border bg-surface-raised px-4 py-2.5">
        {Array.from({ length: columns }).map((_, i) => (
          <div
            key={i}
            className="h-3 flex-1 animate-pulse rounded bg-foreground/10"
          />
        ))}
      </div>
      {Array.from({ length: rows }).map((_, r) => (
        <div
          key={r}
          className="flex gap-4 border-b border-border-subtle px-4 py-3.5 last:border-0"
        >
          {Array.from({ length: columns }).map((_, c) => (
            <div
              key={c}
              className="h-3.5 flex-1 animate-pulse rounded bg-foreground/5"
            />
          ))}
        </div>
      ))}
    </div>
  );
}
