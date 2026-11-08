'use client';

import { useEffect, useState } from 'react';
import type { ColumnDef } from '@tanstack/react-table';
import { useQueryClient } from '@tanstack/react-query';
import { DataTable } from '@/components/data-table';
import { confirmModal } from '@/components/confirm-dialog';
import { showToast } from '@/components/toast-stack';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input, Select } from '@/components/ui/input';
import { ErrorBanner, formatDateTime } from '@/components/admin/admin-ui';
import { unlockUser } from '@/features/admin/users-api';
import {
  USER_ROLE_FILTERS,
  USER_STATUS_FILTERS,
  type AdminUserView,
  type UserRoleFilter,
  type UserStatusFilter,
} from '@/features/admin/users-types';
import { ADMIN_USERS_KEY, useAdminUsers, useUserListParams } from '@/hooks/admin/use-admin-users';
import { useI18n } from '@/lib/i18n';
import { useAuthStore } from '@/stores/auth-store';
import { adminErrorText } from './admin-error-text';
import { LockUserDialog } from './lock-user-dialog';
import { SelfGuard } from './self-guard';

const SEARCH_DEBOUNCE_MS = 300;
const DEFAULT_PAGE_SIZE = 20;

export function isSelf(user: AdminUserView, email: string | undefined): boolean {
  return Boolean(email) && user.email.toLowerCase() === email?.toLowerCase();
}

/** Users list: debounced search, role/status filters synced to the URL, lock/unlock. */
export function UsersTableSection({ onOpen }: { onOpen: (id: string) => void }) {
  const { t, locale } = useI18n();
  const queryClient = useQueryClient();
  const me = useAuthStore((s) => s.user?.email);
  const [params, setParams] = useUserListParams();
  const [search, setSearch] = useState(params.q);
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);
  const [locking, setLocking] = useState<AdminUserView | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const { data, isLoading, isError, error, refetch } = useAdminUsers({
    q: params.q || undefined,
    role: params.role || undefined,
    status: params.status || undefined,
    page: params.page,
    pageSize,
  });

  useEffect(() => {
    if (search.trim() === params.q) return;
    const timer = setTimeout(() => setParams({ q: search.trim(), page: 1 }), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [search, params.q, setParams]);

  const refresh = () => void queryClient.invalidateQueries({ queryKey: ADMIN_USERS_KEY });

  async function unlock(user: AdminUserView) {
    const ok = await confirmModal({
      title: t('adminConsole.users.unlockTitle'),
      description: t('adminConsole.users.unlockBody', { email: user.email }),
      confirmText: t('adminConsole.users.unlock'),
      cancelText: t('admin.common.cancel'),
      variant: 'primary',
    });
    if (!ok) return;
    setBusy(user.id);
    try {
      await unlockUser(user.id);
      showToast(t('adminConsole.users.unlocked'), 'success');
      refresh();
    } catch (e) {
      showToast(adminErrorText(t, e, 'adminConsole.users.actionError'), 'error');
    } finally {
      setBusy(null);
    }
  }

  const columns: ColumnDef<AdminUserView, unknown>[] = [
    {
      id: 'user',
      header: t('adminConsole.users.col.user'),
      cell: ({ row: { original: u } }) => (
        <div className="min-w-0">
          <p className="font-medium text-foreground">{u.fullName ?? u.email}</p>
          {u.fullName && <p className="text-[12px] text-muted">{u.email}</p>}
        </div>
      ),
    },
    {
      id: 'roles',
      header: t('adminConsole.users.col.roles'),
      cell: ({ row: { original: u } }) => (
        <div className="flex flex-wrap gap-1">
          {u.roles.map((role) => (
            <Badge key={role} variant={role === 'admin' ? 'accent' : 'neutral'}>
              {t(`adminConsole.users.role.${role}`)}
            </Badge>
          ))}
        </div>
      ),
    },
    {
      id: 'status',
      header: t('adminConsole.users.col.status'),
      cell: ({ row: { original: u } }) => (
        <Badge variant={u.disabledAt ? 'destructive' : 'success'}>
          {t(`adminConsole.users.status.${u.disabledAt ? 'disabled' : 'active'}`)}
        </Badge>
      ),
    },
    {
      id: 'lastLogin',
      header: t('adminConsole.users.col.lastLogin'),
      cell: ({ row: { original: u } }) => (
        <span className="whitespace-nowrap text-[12px] text-muted">{formatDateTime(u.lastLoginAt, locale)}</span>
      ),
    },
    {
      id: 'organizations',
      header: t('adminConsole.users.col.organizations'),
      cell: ({ row: { original: u } }) => (
        <span className="text-[12px] text-muted">
          {u.organizations.map((o) => o.name).join(', ') || '-'}
          {u.organizationCount > u.organizations.length &&
            ` ${t('adminConsole.users.moreOrgs', { count: u.organizationCount - u.organizations.length })}`}
        </span>
      ),
    },
    {
      id: 'actions',
      header: t('adminConsole.users.col.actions'),
      cell: ({ row: { original: u } }) => {
        const self = isSelf(u, me);
        return (
          <div className="flex flex-wrap items-center gap-1.5">
            <Button size="xs" variant="secondary" onClick={() => onOpen(u.id)}>
              {t('adminConsole.users.detail')}
            </Button>
            {u.disabledAt ? (
              <Button size="xs" variant="secondary" loading={busy === u.id} onClick={() => void unlock(u)}>
                {t('adminConsole.users.unlock')}
              </Button>
            ) : (
              <SelfGuard active={self} text={t('adminConsole.users.selfDisabled')}>
                <Button
                  size="xs"
                  variant="destructive"
                  disabled={self}
                  data-testid={`lock-${u.id}`}
                  onClick={() => setLocking(u)}
                >
                  {t('adminConsole.users.lock')}
                </Button>
              </SelfGuard>
            )}
          </div>
        );
      },
    },
  ];

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Input
          type="search"
          aria-label={t('adminConsole.users.search')}
          placeholder={t('adminConsole.users.search')}
          className="w-72"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <Select
          aria-label={t('adminConsole.users.col.roles')}
          className="w-auto min-w-40"
          value={params.role}
          onChange={(e) => setParams({ role: e.target.value as UserRoleFilter | '', page: 1 })}
        >
          <option value="">{t('adminConsole.users.allRoles')}</option>
          {USER_ROLE_FILTERS.map((role) => (
            <option key={role} value={role}>
              {t(`adminConsole.users.role.${role}`)}
            </option>
          ))}
        </Select>
        <Select
          aria-label={t('adminConsole.users.col.status')}
          className="w-auto min-w-40"
          value={params.status}
          onChange={(e) => setParams({ status: e.target.value as UserStatusFilter | '', page: 1 })}
        >
          <option value="">{t('adminConsole.users.allStatuses')}</option>
          {USER_STATUS_FILTERS.map((status) => (
            <option key={status} value={status}>
              {t(`adminConsole.users.status.${status}`)}
            </option>
          ))}
        </Select>
      </div>
      {isError && (
        <ErrorBanner
          message={adminErrorText(t, error, 'adminConsole.users.loadError')}
          onRetry={() => void refetch()}
        />
      )}
      {!(isError && !data) && (
        <DataTable
          columns={columns}
          data={data?.items ?? []}
          isLoading={isLoading}
          emptyMessage={isError ? adminErrorText(t, error, 'adminConsole.users.loadError') : t('adminConsole.users.empty')}
          manualPagination
          pageSize={pageSize}
          pageIndex={params.page - 1}
          pageCount={Math.max(1, data?.totalPages ?? 1)}
          totalItems={data?.total ?? 0}
          onPageChange={(index) => setParams({ page: index + 1 })}
          onPageSizeChange={(size) => {
            setPageSize(size);
            setParams({ page: 1 });
          }}
        />
      )}
      <LockUserDialog user={locking} onClose={() => setLocking(null)} onLocked={refresh} />
    </div>
  );
}
