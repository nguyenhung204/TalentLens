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
  /** Rows per page. */
  pageSize?: number;
  /** Renders a skeleton in place of the table while data loads. */
  isLoading?: boolean;

  // Manual / Server-side pagination
  manualPagination?: boolean;
  pageCount?: number;
  totalItems?: number;
  pageIndex?: number;
  onPageChange?: (page: number) => void;
  onPageSizeChange?: (pageSize: number) => void;
  /** Header click-to-sort (default true). Turn off for server pages: it would only sort the current page. */
  enableSorting?: boolean;
  /** Extra classes for one table row (e.g. a highlighted row). */
  rowClassName?: (row: TData) => string | undefined;
}

export function DataTable<TData>({
  columns,
  data,
  searchPlaceholder,
  emptyMessage,
  onRowClick,
  pageSize = 10,
  isLoading = false,
  manualPagination = false,
  pageCount,
  totalItems,
  pageIndex: controlledPageIndex,
  onPageChange,
  onPageSizeChange,
  enableSorting = true,
  rowClassName,
}: DataTableProps<TData>) {
  const { t } = useI18n();
  const [sorting, setSorting] = useState<SortingState>([]);
  const [globalFilter, setGlobalFilter] = useState('');

  // For client-side pagination
  const [internalPagination, setInternalPagination] = useState<PaginationState>({
    pageIndex: 0,
    pageSize,
  });

  const pagination = manualPagination ? { pageIndex: controlledPageIndex ?? 0, pageSize } : internalPagination;

  const table = useReactTable({
    data,
    columns,
    pageCount: manualPagination ? pageCount : undefined,
    state: { sorting, globalFilter, pagination },
    onSortingChange: setSorting,
    onGlobalFilterChange: setGlobalFilter,
    onPaginationChange: (updater) => {
      if (manualPagination && onPageChange) {
        // updater can be a function or a value
        const nextState =
          typeof updater === 'function' ? updater(pagination) : updater;

        if (nextState.pageIndex !== pagination.pageIndex) {
          onPageChange(nextState.pageIndex);
        }
        if (nextState.pageSize !== pagination.pageSize && onPageSizeChange) {
          onPageSizeChange(nextState.pageSize);
        }
      } else {
        setInternalPagination(updater);
      }
    },
    manualPagination,
    enableSorting,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
    getPaginationRowModel: getPaginationRowModel(),
  });

  const rows = table.getRowModel().rows;
  const filteredCount = manualPagination ? (totalItems ?? 0) : table.getFilteredRowModel().rows.length;
  const { pageIndex, pageSize: currentPageSize } = table.getState().pagination;
  const firstRow = filteredCount === 0 ? 0 : pageIndex * currentPageSize + 1;
  const lastRow = Math.min((pageIndex + 1) * currentPageSize, filteredCount);
  const empty = emptyMessage ?? t('table.noResults');

  const headers = table.getHeaderGroups()[0]?.headers ?? [];

  const renderSortIcon = (sorted: false | 'asc' | 'desc') =>
    sorted === 'asc' ? (
      <CaretUp size={11} weight="bold" className="text-accent" />
    ) : sorted === 'desc' ? (
      <CaretDown size={11} weight="bold" className="text-accent" />
    ) : (
      <CaretDown size={11} weight="bold" className="opacity-0 group-hover:opacity-40" />
    );

  return (
    <div className="space-y-3">
      {/* Search */}
      {searchPlaceholder && (
        <div className="relative max-w-xs">
          <MagnifyingGlass
            size={15}
            className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted"
          />
          <input
            type="search"
            value={globalFilter}
            onChange={(e) => setGlobalFilter(e.target.value)}
            placeholder={searchPlaceholder}
            className="w-full rounded-md border border-border bg-surface-raised py-2 pl-9 pr-3 text-[13px] text-foreground placeholder:text-muted/70 focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/20"
          />
        </div>
      )}

      {isLoading ? (
        <TableSkeleton columns={columns.length} rows={Math.min(pageSize, 6)} />
      ) : (
        <>
          {/* Desktop table */}
          <div className="hidden md:block">
            <div className="overflow-x-auto">
              <table className="w-full min-w-[56rem] text-sm">
                <thead>
                  {table.getHeaderGroups().map((headerGroup) => (
                    <tr key={headerGroup.id} className="border-b border-border">
                      {headerGroup.headers.map((header) => {
                        const canSort = header.column.getCanSort();
                        const sorted = header.column.getIsSorted();
                        return (
                          <th
                            key={header.id}
                            className="px-4 py-2.5 text-left"
                          >
                            {header.isPlaceholder ? null : canSort ? (
                              <button
                                type="button"
                                onClick={header.column.getToggleSortingHandler()}
                                className={`group inline-flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-widest transition-colors hover:text-foreground ${sorted ? 'text-accent' : 'text-muted'}`}
                              >
                                {flexRender(
                                  header.column.columnDef.header,
                                  header.getContext(),
                                )}
                                {renderSortIcon(sorted)}
                              </button>
                            ) : (
                              <span className="text-[11px] font-medium uppercase tracking-widest text-muted">
                                {flexRender(
                                  header.column.columnDef.header,
                                  header.getContext(),
                                )}
                              </span>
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
                        className="px-4 py-14 text-center text-[13px] text-muted"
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
                        className={`border-b border-border-subtle transition-colors last:border-0 hover:bg-surface/60 ${
                          onRowClick ? 'cursor-pointer' : ''
                        } ${rowClassName?.(row.original) ?? ''}`}
                      >
                        {row.getVisibleCells().map((cell) => (
                          <td key={cell.id} className="px-4 py-2.5 align-middle">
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

          {/* Mobile card list */}
          <div className="space-y-2 md:hidden">
            {rows.length === 0 ? (
              <div className="rounded-lg border border-border bg-surface px-4 py-12 text-center text-[13px] text-muted">
                {empty}
              </div>
            ) : (
              rows.map((row) => (
                <div
                  key={row.id}
                  onClick={onRowClick ? () => onRowClick(row.original) : undefined}
                  className={`rounded-lg border border-border bg-surface p-4 ${
                    onRowClick ? 'cursor-pointer active:bg-surface-raised' : ''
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
                          <dt className="shrink-0 text-[11px] font-medium uppercase tracking-widest text-muted">
                            {header && !header.isPlaceholder
                              ? flexRender(
                                  header.column.columnDef.header,
                                  header.getContext(),
                                )
                              : null}
                          </dt>
                          <dd className="min-w-0 text-right text-[13px] text-foreground">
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

          {/* Pagination */}
          <div className="flex flex-wrap items-center justify-between gap-3 px-1 pt-2">
            <div className="flex flex-wrap items-center gap-3">
              <p className="text-[12px] tabular-nums text-muted">
                {t('table.showing', {
                  from: firstRow,
                  to: lastRow,
                  count: filteredCount,
                })}
              </p>
              {/* Page size selector */}
              <div className="flex items-center gap-1.5 text-[12px] text-muted">
                <span>{t('table.pageSize')}:</span>
                <select
                  aria-label={t('table.pageSize')}
                  value={currentPageSize}
                  onChange={(e) => {
                    const newSize = Number(e.target.value);
                    if (manualPagination && onPageSizeChange) {
                      onPageSizeChange(newSize);
                    } else {
                      table.setPageSize(newSize);
                    }
                  }}
                  className="rounded border border-border bg-surface px-2 py-0.5 text-[12px] text-foreground focus:border-accent focus:outline-none"
                >
                  {[10, 20, 50].map((size) => (
                    <option key={size} value={size}>
                      {size}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => table.previousPage()}
                disabled={!table.getCanPreviousPage()}
                className="inline-flex items-center gap-1 rounded border border-border px-2 py-1 text-[12px] font-medium text-muted transition-colors hover:bg-surface-raised hover:text-foreground disabled:cursor-not-allowed disabled:opacity-35"
              >
                <CaretLeft size={11} weight="bold" />
                {t('table.previous')}
              </button>

              {/* Page selector */}
              <div className="flex items-center gap-1 text-[12px] text-muted">
                <span>{t('table.page')}</span>
                <select
                  aria-label={t('table.page')}
                  value={pageIndex}
                  onChange={(e) => {
                    const nextIndex = Number(e.target.value);
                    if (manualPagination && onPageChange) {
                      onPageChange(nextIndex);
                    } else {
                      table.setPageIndex(nextIndex);
                    }
                  }}
                  className="rounded border border-border bg-surface px-1.5 py-0.5 text-[12px] tabular-nums text-foreground focus:border-accent focus:outline-none"
                >
                  {Array.from({ length: Math.max(1, table.getPageCount()) }, (_, i) => (
                    <option key={i} value={i}>
                      {i + 1}
                    </option>
                  ))}
                </select>
                <span className="tabular-nums">
                  / {Math.max(1, table.getPageCount())}
                </span>
              </div>

              <button
                type="button"
                onClick={() => table.nextPage()}
                disabled={!table.getCanNextPage()}
                className="inline-flex items-center gap-1 rounded border border-border px-2 py-1 text-[12px] font-medium text-muted transition-colors hover:bg-surface-raised hover:text-foreground disabled:cursor-not-allowed disabled:opacity-35"
              >
                {t('table.next')}
                <CaretRight size={11} weight="bold" />
              </button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

function TableSkeleton({ columns, rows }: { columns: number; rows: number }) {
  return (
    <div className="overflow-hidden">
      <div className="flex gap-4 border-b border-border px-4 py-2.5">
        {Array.from({ length: columns }).map((_, i) => (
          <div
            key={i}
            className="h-2.5 flex-1 animate-pulse rounded bg-foreground/8"
          />
        ))}
      </div>
      {Array.from({ length: rows }).map((_, r) => (
        <div
          key={r}
          className="flex gap-4 border-b border-border-subtle px-4 py-3 last:border-0"
        >
          {Array.from({ length: columns }).map((_, c) => (
            <div
              key={c}
              className="h-3 flex-1 animate-pulse rounded bg-foreground/5"
            />
          ))}
        </div>
      ))}
    </div>
  );
}
