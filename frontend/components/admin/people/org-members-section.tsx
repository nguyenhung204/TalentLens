'use client';

import Link from 'next/link';
import { useState } from 'react';
import type { ColumnDef } from '@tanstack/react-table';
import { DataTable } from '@/components/data-table';
import { Badge } from '@/components/ui/badge';
import { EmptyState } from '@/components/ui/empty-state';
import { Skeleton } from '@/components/ui/skeleton';
import { ErrorBanner, formatDateTime } from '@/components/admin/admin-ui';
import type { AdminOrganizationMember } from '@/features/admin/users-types';
import { isNotFoundError, useAdminOrganization, useAdminOrganizationMembers } from '@/hooks/admin/use-admin-orgs';
import { adminErrorText } from '@/components/admin/people/admin-error-text';
import { useI18n } from '@/lib/i18n';

const DEFAULT_PAGE_SIZE = 20;

/** Link from a member to the users page filtered on their e-mail (AC5.3). */
export function userSearchHref(email: string): string {
  return `/admin/people/users?q=${encodeURIComponent(email)}`;
}

/** Organization summary (counts) for the detail page header. */
export function OrgSummarySection({ id }: { id: string }) {
  const { t, locale } = useI18n();
  const { data: org, isLoading, isError, error, refetch } = useAdminOrganization(id);
  if (isLoading) return <Skeleton className="h-20 w-full" />;
  // Unknown or malformed id: a plain "not found", no useless retry button.
  if (isError && isNotFoundError(error)) {
    return (
      <EmptyState
        title={t('adminConsole.orgs.notFound')}
        action={
          <Link href="/admin/people/organizations" className="text-[13px] font-medium text-accent hover:underline">
            {t('adminConsole.orgs.back')}
          </Link>
        }
      />
    );
  }
  if (isError || !org) {
    return (
      <ErrorBanner
        message={adminErrorText(t, error, 'adminConsole.orgs.loadError')}
        onRetry={() => void refetch()}
      />
    );
  }
  const stats: Array<[string, string]> = [
    [t('adminConsole.orgs.col.members'), String(org.memberCount)],
    [t('adminConsole.orgs.col.campaigns'), String(org.campaignCount)],
    [t('adminConsole.orgs.col.sessions'), String(org.sessionCount)],
    [t('adminConsole.orgs.col.lastSession'), formatDateTime(org.lastSessionAt, locale)],
  ];
  return (
    <div className="space-y-3">
      <div>
        <h1 className="text-[20px] font-semibold tracking-tight text-foreground">{org.name}</h1>
        <p className="text-[13px] text-muted">{[org.slug, org.emailDomain].filter(Boolean).join(' · ')}</p>
      </div>
      <dl className="grid grid-cols-4 gap-3">
        {stats.map(([label, value]) => (
          <div key={label} className="rounded-lg border border-border bg-surface px-4 py-3">
            <dt className="text-[12px] text-muted">{label}</dt>
            <dd className="mt-1 text-[18px] font-semibold tabular-nums text-foreground">{value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

/** Paged members of one organization (read-only). */
export function OrgMembersSection({ id }: { id: string }) {
  const { t, locale } = useI18n();
  const [pageIndex, setPageIndex] = useState(0);
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);
  const { data, isLoading, isError, error, refetch } = useAdminOrganizationMembers(id, {
    page: pageIndex + 1,
    pageSize,
  });

  // The summary above already says "not found"; do not repeat it here.
  if (isError && isNotFoundError(error)) return null;

  const columns: ColumnDef<AdminOrganizationMember, unknown>[] = [
    {
      id: 'user',
      header: t('adminConsole.users.col.user'),
      cell: ({ row: { original: m } }) => (
        <div className="min-w-0">
          <Link href={userSearchHref(m.email)} className="font-medium text-accent hover:underline">
            {m.fullName ?? m.email}
          </Link>
          {m.fullName && <p className="text-[12px] text-muted">{m.email}</p>}
        </div>
      ),
    },
    {
      id: 'orgRole',
      header: t('adminConsole.orgs.col.orgRole'),
      cell: ({ row }) => <Badge variant="neutral">{row.original.orgRole}</Badge>,
    },
    {
      id: 'status',
      header: t('adminConsole.users.col.status'),
      cell: ({ row: { original: m } }) => (
        <Badge variant={m.disabledAt ? 'destructive' : 'success'}>
          {t(`adminConsole.users.status.${m.disabledAt ? 'disabled' : 'active'}`)}
        </Badge>
      ),
    },
    {
      id: 'lastLogin',
      header: t('adminConsole.users.col.lastLogin'),
      cell: ({ row }) => (
        <span className="whitespace-nowrap text-[12px] text-muted">{formatDateTime(row.original.lastLoginAt, locale)}</span>
      ),
    },
    {
      id: 'joinedAt',
      header: t('adminConsole.orgs.col.joinedAt'),
      cell: ({ row }) => (
        <span className="whitespace-nowrap text-[12px] text-muted">{formatDateTime(row.original.joinedAt, locale)}</span>
      ),
    },
  ];

  return (
    <section className="space-y-3">
      <h2 className="text-[15px] font-semibold text-foreground">{t('adminConsole.orgs.members')}</h2>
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
          emptyMessage={isError ? adminErrorText(t, error, 'adminConsole.orgs.loadError') : t('adminConsole.orgs.noMembers')}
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
    </section>
  );
}
