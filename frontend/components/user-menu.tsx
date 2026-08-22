'use client';

import { SignOut } from '@phosphor-icons/react';
import { useAuthStore } from '@/stores/auth-store';
import { useI18n } from '@/lib/i18n';
import { Button } from '@/components/ui/button';

export function UserMenu() {
  const { t } = useI18n();
  const user = useAuthStore((s) => s.user);
  const logout = useAuthStore((s) => s.logout);

  return (
    <div className="flex items-center gap-2">
      <span className="hidden text-[13px] text-muted sm:inline-block">
        {user?.email ?? ''}
      </span>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        onClick={logout}
        aria-label={t('nav.logout')}
        leftIcon={<SignOut size={16} aria-hidden="true" />}
      >
        <span className="hidden sm:inline">{t('nav.logout')}</span>
      </Button>
    </div>
  );
}
