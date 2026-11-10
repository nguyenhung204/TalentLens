'use client';

import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { RightDrawer, RightDrawerContent } from '@/components/ui/right-drawer';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { confirmModal } from '@/components/confirm-dialog';
import { showToast } from '@/components/toast-stack';
import { ErrorBanner, formatDateTime } from '@/components/admin/admin-ui';
import { changeUserRoles } from '@/features/admin/users-api';
import type { AdminUserView, RoleChange } from '@/features/admin/users-types';
import { ADMIN_USERS_KEY, useAdminUser } from '@/hooks/admin/use-admin-users';
import { useI18n } from '@/lib/i18n';
import { useAuthStore } from '@/stores/auth-store';
import { adminErrorText } from './admin-error-text';
import { SelfGuard } from './self-guard';
import { isSelf } from './users-table-section';

const MANAGED_ROLES = ['admin', 'recruiter'] as const;

/** User detail: lock state, organizations and the two managed role switches. */
export function UserDetailDrawer({ id, onClose }: { id: string | null; onClose: () => void }) {
  const { t, locale } = useI18n();
  const { data: user, isLoading, isError, error, refetch } = useAdminUser(id);

  return (
    <RightDrawer open={id !== null} onOpenChange={(open) => !open && onClose()}>
      <RightDrawerContent title={user?.email ?? t('adminConsole.users.detail')}>
        {isLoading && <Skeleton className="h-40 w-full" />}
        {isError && (
          <ErrorBanner message={adminErrorText(t, error, 'adminConsole.users.loadError')} onRetry={() => void refetch()} />
        )}
        {user && (
          <div className="space-y-5 text-[13px]">
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5">
              <dt className="text-muted">{t('adminConsole.users.col.user')}</dt>
              <dd className="text-foreground">{user.fullName ?? '-'}</dd>
              <dt className="text-muted">{t('adminConsole.users.col.lastLogin')}</dt>
              <dd className="text-foreground">{formatDateTime(user.lastLoginAt, locale)}</dd>
              <dt className="text-muted">{t('adminConsole.users.createdAt')}</dt>
              <dd className="text-foreground">{formatDateTime(user.createdAt, locale)}</dd>
            </dl>
            {user.disabledAt && (
              <p role="status" className="break-words rounded-md bg-destructive-subtle px-3 py-2 text-destructive">
                {t('adminConsole.users.lockedInfo', {
                  time: formatDateTime(user.disabledAt, locale),
                  reason: user.disabledReason ?? '-',
                })}
              </p>
            )}
            <RoleSwitches user={user} />
            <section>
              <h3 className="mb-2 font-semibold text-foreground">{t('adminConsole.users.col.organizations')}</h3>
              {user.organizations.length === 0 ? (
                <p className="text-muted">{t('adminConsole.users.noOrganizations')}</p>
              ) : (
                <ul className="space-y-1">
                  {user.organizations.map((org) => (
                    <li key={org.id} className="flex min-w-0 items-center gap-2">
                      <span className="min-w-0 break-words text-foreground">{org.name}</span>
                      <Badge variant="neutral">{org.role}</Badge>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>
        )}
      </RightDrawerContent>
    </RightDrawer>
  );
}

export function RoleSwitches({ user }: { user: AdminUserView }) {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const me = useAuthStore((s) => s.user?.email);
  const [busy, setBusy] = useState(false);
  const self = isSelf(user, me);
  const current: RoleChange = { admin: user.roles.includes('admin'), recruiter: user.roles.includes('recruiter') };

  /** Switching `role` off would leave the user with no role at all (the gateway answers NO_ROLES). */
  function wouldEmpty(role: (typeof MANAGED_ROLES)[number]): boolean {
    if (!current[role]) return false;
    const other = MANAGED_ROLES.find((r) => r !== role);
    const rest = user.roles.some((r) => !(MANAGED_ROLES as readonly string[]).includes(r));
    return !rest && !(other && current[other]);
  }

  async function toggle(role: (typeof MANAGED_ROLES)[number]) {
    const next: RoleChange = { ...current, [role]: !current[role] };
    // Say exactly what changes: grant or remove which role, for whom.
    const action = next[role] ? 'grant' : 'revoke';
    const params = { role: t(`adminConsole.users.role.${role}`), email: user.email };
    const ok = await confirmModal({
      title: t(`adminConsole.users.role.${action}Title`, params),
      description: t(`adminConsole.users.role.${action}Body`, params),
      confirmText: t(`adminConsole.users.role.${action}Confirm`),
      cancelText: t('admin.common.cancel'),
      variant: action === 'revoke' ? 'destructive' : 'primary',
    });
    if (!ok) return;
    setBusy(true);
    try {
      const result = await changeUserRoles(user.id, next);
      const deferred = result.sessionRevocation === 'deferred';
      showToast(
        t(deferred ? 'adminConsole.users.rolesSavedDeferred' : 'adminConsole.users.rolesSaved'),
        deferred ? 'info' : 'success',
      );
      await queryClient.invalidateQueries({ queryKey: ADMIN_USERS_KEY });
    } catch (e) {
      showToast(adminErrorText(t, e, 'adminConsole.users.actionError'), 'error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section>
      <h3 className="mb-1 font-semibold text-foreground">{t('adminConsole.users.rolesTitle')}</h3>
      <p className="mb-2 text-[12px] text-muted">{t('adminConsole.users.rolesHint')}</p>
      <div className="space-y-2">
        {MANAGED_ROLES.map((role) => {
          const selfLocked = self && role === 'admin';
          const lastRole = wouldEmpty(role);
          const locked = selfLocked || lastRole;
          const reasonId = `role-lock-reason-${role}`;
          const reason = t(selfLocked ? 'adminConsole.users.selfDisabled' : 'adminConsole.users.lastRoleDisabled');
          return (
            <SelfGuard key={role} active={locked} text={reason}>
              <div className="flex flex-wrap items-center gap-x-2">
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    role="switch"
                    aria-checked={current[role]}
                    aria-describedby={locked ? reasonId : undefined}
                    className="h-4 w-4 accent-[var(--color-accent)]"
                    checked={current[role]}
                    disabled={busy || locked}
                    onChange={() => void toggle(role)}
                  />
                  <span className="text-foreground">{t(`adminConsole.users.role.${role}`)}</span>
                </label>
                {locked && (
                  <span id={reasonId} className="text-[11px] text-muted">
                    {reason}
                  </span>
                )}
              </div>
            </SelfGuard>
          );
        })}
      </div>
    </section>
  );
}
