'use client';

import { SignOut } from '@phosphor-icons/react';
import { useAuthStore } from '@/stores/auth-store';
import { useI18n } from '@/lib/i18n';

export function UserMenu() {
  const { t } = useI18n();
  const user = useAuthStore((s) => s.user);
  const logout = useAuthStore((s) => s.logout);

  return (
    <div className="flex items-center gap-2">
      <span className="hidden text-[13px] text-muted sm:inline-block">
        {user?.email ?? ''}
      </span>
      <button
        type="button"
        onClick={logout}
        aria-label={t('nav.logout')}
        className="flex items-center gap-1.5 rounded-md px-2 py-1.5 text-[13px] text-muted transition-colors hover:bg-surface-raised hover:text-foreground"
      >
        <SignOut size={16} aria-hidden="true" />
        <span className="hidden sm:inline">{t('nav.logout')}</span>
      </button>
    </div>
  );
}
