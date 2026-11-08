'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import type { ColumnDef } from '@tanstack/react-table';
import { DataTable } from '@/components/data-table';
import { Input } from '@/components/ui/input';
import { ErrorBanner, formatDateTime } from '@/components/admin/admin-ui';
import type { AdminOrganizationView } from '@/features/admin/users-types';
import { useAdminOrganizations } from '@/hooks/admin/use-admin-orgs';
import { adminErrorText } from '@/components/admin/people/admin-error-text';
import { useI18n } from '@/lib/i18n';

const SEARCH_DEBOUNCE_MS = 300;
const DEFAULT_PAGE_SIZE = 20;

/** Organizations list with member / campaign / session counts (read-only). */
export function OrgsTableSection() {
  const { t, locale } = useI18n();
  const [search, setSearch] = useState('');
  const [q, setQ] = useState('');
  const [pageIndex, setPageIndex] = useState(0);
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);
  const { data, isLoading, isError, error, refetch } = useAdminOrganizations({
    q: q || undefined,
    page: pageIndex + 1,
    pageSize,
  });

  useEffect(() => {
    const next = search.trim();
    if (next === q) return;
    const timer = setTimeout(() => {
      setQ(next);
      setPageIndex(0);
    }, SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [search, q]);

  const count = (value: number) => <span className="tabular-nums">{value}</span>;
  const columns: ColumnDef<AdminOrganizationView, unknown>[] = [
    {
      id: 'name',
      header: t('adminConsole.orgs.col.name'),
      cell: ({ row: { original: o } }) => (
        <div className="min-w-0">
          <Link href={`/admin/people/organizations/${o.id}`} className="font-medium text-accent hover:underline">
            {o.name}
          </Link>
          <p className="text-[12px] text-muted">{o.emailDomain ?? o.slug}</p>
        </div>
      ),
    },
    { id: 'members', header: t('adminConsole.orgs.col.members'), cell: ({ row }) => count(row.original.memberCount) },
    { id: 'campaigns', header: t('adminConsole.orgs.col.campaigns'), cell: ({ row }) => count(row.original.campaignCount) },
    { id: 'sessions', header: t('adminConsole.orgs.col.sessions'), cell: ({ row }) => count(row.original.sessionCount) },
    {
      id: 'lastSession',
      header: t('adminConsole.orgs.col.lastSession'),
      cell: ({ row }) => (
        <span className="whitespace-nowrap text-[12px] text-muted">{formatDateTime(row.original.lastSessionAt, locale)}</span>
      ),
    },
    {
      id: 'createdAt',
      header: t('adminConsole.orgs.col.createdAt'),
      cell: ({ row }) => (
        <span className="whitespace-nowrap text-[12px] text-muted">{formatDateTime(row.original.createdAt, locale)}</span>
      ),
    },
  ];

  return (
    <div className="space-y-3">
      <Input
        type="search"
        aria-label={t('adminConsole.orgs.search')}
        placeholder={t('adminConsole.orgs.search')}
        className="w-72"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
      />
      {isError && (
        <ErrorBanner
          message={adminErrorText(t, error, 'adminConsole.orgs.loadError')}
          onRetry={() => void refetch()}
        />
      )}
      {!(isError && !data) && (
        <DataTable
          columns={columns}
          data={data?.items ?? []}
          isLoading={isLoading}
          emptyMessage={isError ? adminErrorText(t, error, 'adminConsole.orgs.loadError') : t('adminConsole.orgs.empty')}
          manualPagination
          pageSize={pageSize}
          pageIndex={pageIndex}
          pageCount={Math.max(1, data?.totalPages ?? 1)}
          totalItems={data?.total ?? 0}
          onPageChange={setPageIndex}
          onPageSizeChange={(size) => {
            setPageSize(size);
            setPageIndex(0);
          }}
        />
      )}
    </div>
  );
}
