'use client';

import Link from 'next/link';
import { useI18n } from '@/lib/i18n';
import type { InviteInfo } from './types';

/** Error / terminal-invite panel (retry only when the user can act). */
export function InviteErrorPanel({
  error,
  invite,
  inviteClosed,
  onRetry,
}: {
  error: string;
  invite: InviteInfo;
  inviteClosed: boolean;
  onRetry: () => void;
}) {
  const { t } = useI18n();
  return (
    <div className="space-y-3 p-8 text-center">
      <p role="alert" className="text-sm text-destructive">
        {error}
      </p>
      {inviteClosed ? (
        <p className="mx-auto max-w-md text-xs text-muted">
          {t(`invite.${invite.status.toLowerCase()}Help`, {
            org: invite.organization_name ?? t('invite.theRecruiter'),
          })}
        </p>
      ) : (
        <button
          type="button"
          onClick={onRetry}
          className="rounded-md bg-accent px-3.5 py-2 text-sm font-medium text-white transition-colors hover:bg-accent-hover"
        >
          {t('common.retry')}
        </button>
      )}
      <div className="flex items-center justify-center gap-4">
        {invite.status === 'COMPLETED' && (
          <Link href="/candidate" className="text-sm text-accent hover:underline">
            {t('invite.viewHistory')}
          </Link>
        )}
        <Link href="/" className="text-sm text-muted hover:underline">
          {t('common.back')}
        </Link>
      </div>
    </div>
  );
}

/** Verifying placeholder inside the card (step === 'verify'). */
export function InviteVerifyingPanel() {
  return <div className="m-6 h-24 animate-pulse rounded-md bg-foreground/5" />;
}

/** Signed-out candidates log in / register, then come back to /i/<token>. */
export function InviteLoginPanel({
  token,
  onLogin,
}: {
  token: string;
  onLogin: () => void;
}) {
  const { t } = useI18n();
  return (
    <div className="space-y-4 p-8 text-center">
      <p className="text-sm text-foreground">{t('invite.loginRequired')}</p>
      <button
        type="button"
        onClick={onLogin}
        className="rounded-md bg-accent px-3.5 py-2 text-sm font-medium text-white hover:bg-accent-hover transition-colors"
      >
        {t('login.submit')}
      </button>
      <p className="text-xs text-muted">
        {t('invite.noAccount')}{' '}
        <Link
          href="/register"
          onClick={() =>
            sessionStorage.setItem('redirect_after_login', `/i/${token}`)
          }
          className="text-accent hover:underline"
        >
          {t('register.title')}
        </Link>
      </p>
    </div>
  );
}
