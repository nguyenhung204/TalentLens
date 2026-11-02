'use client';

import { useI18n } from '@/lib/i18n';
import type { InviteInfo } from './types';

/** Panel 1: invitation intro + claim button. */
export function InviteClaimPanel({
  invite,
  busy,
  onClaim,
}: {
  invite: InviteInfo;
  busy: boolean;
  onClaim: () => void;
}) {
  const { t } = useI18n();
  return (
    <section className="w-full shrink-0 space-y-4 p-8 text-center">
      <p className="text-sm text-foreground">
        {t('invite.introLine')}{' '}
        <span className="font-medium">{invite.campaign_title}</span>
        {invite.organization_name && (
          <>
            {' '}
            {t('invite.introBy')}{' '}
            <span className="font-medium">{invite.organization_name}</span>
          </>
        )}
        .
      </p>
      <p className="mx-auto max-w-md text-xs text-muted">
        {t('invite.introDetail')}
      </p>
      <button
        type="button"
        onClick={onClaim}
        disabled={busy}
        className="rounded-md bg-accent px-4 py-2.5 text-sm font-medium text-white hover:bg-accent-hover disabled:opacity-50 transition-colors"
      >
        {busy
          ? t('common.loading')
          : invite.status === 'IN_PROGRESS'
            ? t('invite.resume')
            : t('common.next')}
      </button>
    </section>
  );
}

/** Panel 4: ready screen with the start/resume button. */
export function InviteReadyPanel({
  consentScreen,
  resume,
  onStart,
}: {
  consentScreen: boolean;
  resume: boolean | undefined;
  onStart: () => void;
}) {
  const { t } = useI18n();
  return (
    <section className="w-full shrink-0 space-y-4 p-8 text-center">
      <h2 className="text-sm font-medium text-foreground">
        {t('invite.readyTitle')}
      </h2>
      <p className="mx-auto max-w-md text-sm text-muted">
        {t('invite.readyDetail')}
      </p>
      {consentScreen && (
        <p className="mx-auto max-w-md rounded-md border border-warning/30 bg-warning/10 px-3 py-2 text-xs text-foreground">
          {t('invite.readyFullscreenNote')}
        </p>
      )}
      <button
        type="button"
        onClick={onStart}
        className="inline-block rounded-md bg-accent px-5 py-2.5 text-sm font-medium text-white hover:bg-accent-hover transition-colors"
      >
        {resume ? t('invite.resume') : t('invite.start')}
      </button>
    </section>
  );
}
