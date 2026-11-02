'use client';

import Link from 'next/link';
import { useI18n } from '@/lib/i18n';

/** Verify failed (unknown token / network): message + help + back link. */
export function InviteFatal({ message }: { message: string }) {
  const { t } = useI18n();
  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4 py-8">
      <div className="w-full max-w-2xl overflow-hidden rounded-lg border border-border bg-surface p-8 text-center">
        <p role="alert" className="text-sm text-destructive">
          {message}
        </p>
        <p className="mx-auto mt-2 max-w-md text-xs text-muted">
          {t('invite.notFoundHelp')}
        </p>
        <Link
          href="/"
          className="mt-3 inline-block text-sm text-accent hover:underline"
        >
          {t('common.back')}
        </Link>
      </div>
    </div>
  );
}

/** Placeholder card while the invite token is being verified. */
export function InviteSkeleton() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4 py-8">
      <div className="w-full max-w-2xl overflow-hidden rounded-lg border border-border bg-surface">
        <div className="m-6 h-24 animate-pulse rounded-md bg-foreground/5" />
      </div>
    </div>
  );
}
